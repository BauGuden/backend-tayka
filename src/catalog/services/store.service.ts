import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { type EntityManager } from 'typeorm';
import { GrupoCompra, Oferta, DestinoOferta } from '../../commerce/entities';
import { Ciudad } from '../../geography/entities/ciudades.entity';
import { DatabaseService } from '../../geography/services/database.service';
import type { CreateStoreDto, PublishProductDto } from '../dto/store.dto';
import {
  ArchivoProducto,
  Categoria,
  Proveedor,
  UsuarioProveedor,
} from '../entities';

export const productPhotoLimit = 2 * 1024 * 1024;
type Store = {
  id: string;
  nombreComercial: string;
  ciudadId: string | null;
  estado: string;
  rol: string;
};
type StoreProduct = {
  id: string;
  nombre: string;
  estado: string;
  ofertaId: string;
  grupoId: string | null;
};
const membershipFields = `p.id, COALESCE(p.nombre_comercial, p.razon_social) AS "nombreComercial", p.ciudad_id AS "ciudadId", p.estado, m.rol_integrante AS rol`;

function imageMime(photo: Buffer) {
  if (
    photo.length >= 8 &&
    photo.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
  )
    return 'image/png';
  if (
    photo.length >= 4 &&
    photo[0] === 0xff &&
    photo[1] === 0xd8 &&
    photo[2] === 0xff
  )
    return 'image/jpeg';
  if (
    photo.length >= 16 &&
    photo.toString('ascii', 0, 4) === 'RIFF' &&
    photo.toString('ascii', 8, 12) === 'WEBP'
  )
    return 'image/webp';
  throw new BadRequestException('Sube una foto JPEG, PNG o WebP válida.');
}

@Injectable()
export class StoreService {
  constructor(private readonly database: DatabaseService) {}

  stores(userId: string) {
    return this.database.read(Proveedor, (repository) =>
      repository.query<Store[]>(
        `SELECT ${membershipFields}
      FROM catalog.usuarios_proveedor m JOIN catalog.proveedores p ON p.id = m.proveedor_id
      WHERE m.usuario_id = $1 AND m.esta_activo AND p.eliminado_en IS NULL ORDER BY p.creado_en, p.id`,
        [userId],
      ),
    );
  }

  createStore(userId: string, body: CreateStoreDto) {
    return this.database.read(Proveedor, ({ manager }) =>
      manager.transaction(async (tx) => {
        await tx.query(
          'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
          [`tienda:${userId}`],
        );
        const [existing] = await tx.query<Store[]>(
          `SELECT ${membershipFields}
        FROM catalog.usuarios_proveedor m JOIN catalog.proveedores p ON p.id = m.proveedor_id
        WHERE m.usuario_id = $1 AND m.rol_integrante = 'propietario' AND m.esta_activo AND p.eliminado_en IS NULL
        ORDER BY p.creado_en, p.id LIMIT 1`,
          [userId],
        );
        if (existing) return existing;
        if (!(await tx.existsBy(Ciudad, { id: body.ciudadId })))
          throw new BadRequestException('Elige una ciudad válida.');
        const id = randomUUID();
        const store = {
          id,
          nombreComercial: body.nombreComercial,
          ciudadId: body.ciudadId,
          estado: 'registrado',
        };
        await tx.insert(Proveedor, {
          ...store,
          razonSocial: store.nombreComercial,
        });
        await tx.insert(UsuarioProveedor, {
          proveedorId: id,
          usuarioId: userId,
          rolIntegrante: 'propietario',
        });
        return { ...store, rol: 'propietario' };
      }),
    );
  }

  products(userId: string, storeId: string) {
    return this.database.read(Proveedor, async ({ manager }) => {
      await this.membership(manager, userId, storeId);
      return manager.query<StoreProduct[]>(
        `SELECT p.id, p.nombre, p.estado, o.id AS "ofertaId", g.id AS "grupoId"
        FROM commerce.ofertas o JOIN catalog.variantes_producto v ON v.id = o.variante_id
        JOIN catalog.productos p ON p.id = v.producto_id
        LEFT JOIN LATERAL (SELECT id FROM commerce.grupos_compra WHERE oferta_id = o.id ORDER BY abierto_en DESC, id DESC LIMIT 1) g ON true
        WHERE o.proveedor_id = $1 AND p.eliminado_en IS NULL ORDER BY o.creado_en DESC, o.id DESC LIMIT 100`,
        [storeId],
      );
    });
  }

  publish(
    userId: string,
    storeId: string,
    body: PublishProductDto,
    photo?: Buffer,
  ) {
    if (!photo?.length || photo.length > productPhotoLimit)
      throw new BadRequestException('Elige una foto de hasta 2 MB.');
    const mime = imageMime(photo);
    if (body.compradores > body.unidades)
      throw new BadRequestException(
        'Los compradores mínimos no pueden superar las unidades disponibles.',
      );
    return this.database.read(Proveedor, ({ manager }) =>
      manager.transaction(async (tx) => {
        const store = await this.membership(tx, userId, storeId, true);
        const city = store.ciudadId;
        if (!city)
          throw new ConflictException(
            'La tienda necesita una ciudad de retiro para publicar.',
          );
        const slug = `tienda-${storeId}-${body.operacionId}`;
        const [existing] = await tx.query<StoreProduct[]>(
          `SELECT p.id, p.nombre, p.estado, o.id AS "ofertaId", g.id AS "grupoId"
        FROM catalog.productos p JOIN catalog.variantes_producto v ON v.producto_id = p.id
        JOIN commerce.ofertas o ON o.variante_id = v.id AND o.proveedor_id = $1
        JOIN commerce.grupos_compra g ON g.oferta_id = o.id
        WHERE p.identificador_url = $2 LIMIT 1`,
          [storeId, slug],
        );
        if (existing) return existing;
        if (
          !(await tx.existsBy(Categoria, {
            id: body.categoriaId,
            estaActivo: true,
          }))
        )
          throw new BadRequestException('Elige una categoría activa.');
        const [id, varianteId, archivoId, ofertaId, versionId, grupoId] =
          Array.from({ length: 6 }, () => randomUUID());
        const [{ now, closes }] = await tx.query<{ now: Date; closes: Date }[]>(
          `SELECT now() AS now, now() + $1::int * interval '1 day' AS closes`,
          [body.dias],
        );
        const units = String(body.unidades);
        await tx.query(
          `INSERT INTO catalog.productos (id, categoria_id, nombre, descripcion, identificador_url, creado_por, estado)
          VALUES ($1, $2, $3, $4, $5, $6, 'activo')`,
          [id, body.categoriaId, body.nombre, body.descripcion, slug, userId],
        );
        await tx.query(
          `INSERT INTO catalog.variantes_producto (id, producto_id, sku, nombre, unidad)
          VALUES ($1, $2, $3, $4, $5)`,
          [
            varianteId,
            id,
            `TAYKA-${varianteId}`,
            body.nombre.slice(0, 180),
            body.unidad,
          ],
        );
        await tx.insert(ArchivoProducto, {
          id: archivoId,
          productoId: id,
          varianteId,
          urlArchivo: `/catalog/imagenes/${archivoId}`,
          textoAlternativo: body.nombre,
          tipoMime: mime,
          contenido: photo,
        });
        await tx.insert(Oferta, {
          id: ofertaId,
          proveedorId: storeId,
          varianteId,
          titulo: body.nombre,
          precioUnitario: body.precio,
          cantidadMinimaPedido: units,
          minimoCompradores: body.compradores,
          cantidadMaxima: units,
          vigenteDesde: now,
          vigenteHasta: closes,
          estado: 'activo',
          descripcionCondiciones: 'Retiro en la ciudad de la tienda.',
        });
        await tx.insert(DestinoOferta, {
          ofertaId,
          ciudadId: city,
          modalidadEntrega: 'retiro',
        });
        const conditions = {
          precio: body.precio,
          moneda: 'BOB',
          cantidad: units,
          compradores: body.compradores,
          ciudadId: city,
          modalidad: 'retiro',
        };
        await tx.query(
          `INSERT INTO commerce.versiones_oferta (id, oferta_id, numero_version, creado_por, condiciones_fijadas)
          VALUES ($1, $2, 1, $3, $4::jsonb)`,
          [versionId, ofertaId, userId, JSON.stringify(conditions)],
        );
        await tx.insert(GrupoCompra, {
          id: grupoId,
          ofertaId,
          versionOfertaId: versionId,
          abiertoPor: userId,
          codigoGrupo: grupoId,
          cantidadMinimaFijada: units,
          minimoCompradoresFijado: body.compradores,
          precioFijado: body.precio,
          abiertoEn: now,
          plazoAdhesion: closes,
        });
        return { id, nombre: body.nombre, estado: 'activo', ofertaId, grupoId };
      }),
    );
  }

  async photo(id: string) {
    const [photo] = await this.database.read(ArchivoProducto, (repository) =>
      repository.query<{ contenido: Buffer; mime: string }[]>(
        `SELECT a.contenido, a.tipo_mime AS mime
      FROM catalog.archivos_producto a JOIN catalog.productos p ON p.id = a.producto_id
      WHERE a.id = $1 AND a.contenido IS NOT NULL AND p.estado = 'activo' AND p.eliminado_en IS NULL`,
        [id],
      ),
    );
    if (!photo) throw new NotFoundException('Foto no disponible.');
    return photo;
  }

  private async membership(
    tx: EntityManager,
    userId: string,
    storeId: string,
    publish = false,
  ): Promise<Store> {
    const [store] = await tx.query<Store[]>(
      `SELECT ${membershipFields}
      FROM catalog.usuarios_proveedor m JOIN catalog.proveedores p ON p.id = m.proveedor_id
      WHERE m.usuario_id = $1 AND m.proveedor_id = $2 AND m.esta_activo AND p.eliminado_en IS NULL
      ${publish ? 'FOR UPDATE OF p, m' : ''}`,
      [userId, storeId],
    );
    if (!store)
      throw new ForbiddenException('Tu cuenta no pertenece a esta tienda.');
    if (
      publish &&
      (!['propietario', 'administrador', 'editor'].includes(store.rol) ||
        !['registrado', 'verificado'].includes(store.estado))
    ) {
      throw new ForbiddenException(
        'Tu cuenta no puede publicar productos en esta tienda.',
      );
    }
    return store;
  }
}
