import type { DataSource } from 'typeorm';
import type { Seeder } from 'typeorm-extension';

const id = (value: number) =>
  `a7a0d002-0000-4000-8000-${String(value).padStart(12, '0')}`;
const products = [
  {
    category: 1,
    slug: 'cargador-usb-c',
    name: 'Cargador rápido USB-C con cable',
    detail:
      'Adaptador compacto con cable USB-C incluido. Ideal para compartir una caja con amigos o con tu oficina.',
    unit: 'pieza',
    size: 'Cargador y cable',
    image: 'cargador.webp',
    price: '59.90',
    reference: '89.90',
    minimum: 12,
    buyers: 4,
    shares: [3, 3, 3],
  },
  {
    category: 2,
    slug: 'papel-higienico',
    name: 'Papel higiénico doble hoja',
    detail:
      'Rollos suaves de doble hoja para compras familiares o para compartir con vecinos.',
    unit: 'pieza',
    size: 'Rollo doble hoja',
    image: 'papel.webp',
    price: '2.90',
    reference: '4.00',
    minimum: 24,
    buyers: 4,
    shares: [6, 6, 6],
  },
  {
    category: 3,
    slug: 'arroz-seleccionado',
    name: 'Arroz seleccionado de 1 kg',
    detail: 'Paquetes de arroz de 1 kg para abastecer tu despensa.',
    unit: 'paquete',
    size: 'Paquete de 1 kg',
    image: 'arroz.webp',
    price: '9.90',
    reference: '13.50',
    minimum: 20,
    buyers: 4,
    shares: [4, 4, 3],
  },
  {
    category: 3,
    slug: 'cafe-tostado',
    name: 'Café tostado boliviano',
    detail:
      'Café tostado para compartir un lote con tu familia o equipo de trabajo.',
    unit: 'paquete',
    size: 'Paquete de 250 g',
    image: 'cafe.webp',
    price: '33.50',
    reference: '45.50',
    minimum: 16,
    buyers: 4,
    shares: [3, 4],
  },
  {
    category: 2,
    slug: 'jabon-vegetal',
    name: 'Jabón vegetal para el hogar',
    detail: 'Barras de jabón vegetal en presentación individual.',
    unit: 'pieza',
    size: 'Barra de 100 g',
    image: 'jabon.webp',
    price: '6.00',
    reference: '8.00',
    minimum: 18,
    buyers: 4,
    shares: [4, 4, 3],
  },
] as const;

export class MarketplaceSeeder implements Seeder {
  track = false;

  async run(source: DataSource): Promise<void> {
    await source.transaction(async (db) => {
      const [department] = await db.query<{ id: string }[]>(
        `INSERT INTO geography.departamentos (id, nombre) VALUES ($1, 'La Paz')
        ON CONFLICT (nombre) DO UPDATE SET nombre = EXCLUDED.nombre RETURNING id`,
        [id(1)],
      );
      let [city] = await db.query<{ id: string }[]>(
        'SELECT id FROM geography.ciudades WHERE departamento_id = $1 AND nombre = $2 ORDER BY id LIMIT 1',
        [department.id, 'La Paz'],
      );
      if (!city) {
        [city] = await db.query<{ id: string }[]>(
          'INSERT INTO geography.ciudades (id, departamento_id, nombre) VALUES ($1, $2, $3) RETURNING id',
          [id(2), department.id, 'La Paz'],
        );
      }
      for (const [index, name] of [
        'Tecnología',
        'Hogar y limpieza',
        'Despensa familiar',
      ].entries()) {
        await db.query(
          `INSERT INTO catalog.categorias (id, nombre, identificador_url) VALUES ($1, $2, $3)
          ON CONFLICT (id) DO NOTHING`,
          [id(10 + index), name, `tayka-seed-${index + 1}`],
        );
      }
      await db.query(
        `INSERT INTO catalog.proveedores (id, razon_social, nombre_comercial, estado, ciudad_id)
        VALUES ($1, 'Distribución TAYKA Demo', 'Distribución TAYKA', 'verificado', $2) ON CONFLICT (id) DO NOTHING`,
        [id(20), city.id],
      );
      for (let buyer = 0; buyer < 3; buyer++) {
        await db.query(
          `INSERT INTO identity.usuarios (id, correo_electronico, nombres, apellidos, estado)
          VALUES ($1, $2, 'Comprador', 'Demo TAYKA', 'activo') ON CONFLICT (id) DO NOTHING`,
          [id(30 + buyer), `tayka-seed-${buyer}@example.invalid`],
        );
      }

      for (const [index, product] of products.entries()) {
        const first = 100 + index * 10;
        const [
          producto,
          variante,
          foto,
          oferta,
          retiro,
          envio,
          version,
          grupo,
        ] = Array.from({ length: 8 }, (_, number) => id(first + number));
        await db.query(
          `INSERT INTO catalog.productos (id, categoria_id, nombre, identificador_url, descripcion, estado)
          VALUES ($1, $2, $3, $4, $5, 'activo') ON CONFLICT (id) DO NOTHING`,
          [
            producto,
            id(9 + product.category),
            product.name,
            `${product.slug}-tayka-demo`,
            product.detail,
          ],
        );
        await db.query(
          `INSERT INTO catalog.variantes_producto (id, producto_id, sku, nombre, unidad)
          VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO NOTHING`,
          [
            variante,
            producto,
            `TAYKA-SEED-${index + 1}`,
            product.size,
            product.unit,
          ],
        );
        await db.query(
          `INSERT INTO catalog.archivos_producto (id, producto_id, url_archivo, texto_alternativo)
          VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO UPDATE SET url_archivo = EXCLUDED.url_archivo`,
          [foto, producto, `/demo/${product.image}`, product.name],
        );
        await db.query(
          `INSERT INTO commerce.ofertas (id, proveedor_id, variante_id, titulo, descripcion_condiciones,
          precio_unitario, precio_minorista_referencia, cantidad_minima_pedido, minimo_compradores, cantidad_maxima, vigente_desde, vigente_hasta, estado)
          VALUES ($1, $2, $3, $4, 'El lote alcanza el precio publicado cuando se cumplen ambos mínimos. Entrega coordinada en La Paz.',
          $5, $6, $7, $8, $9, now() - interval '1 hour', now() + interval '6 days', 'activo')
          ON CONFLICT (id) DO UPDATE SET vigente_desde = EXCLUDED.vigente_desde, vigente_hasta = EXCLUDED.vigente_hasta WHERE ofertas.estado = 'activo'`,
          [
            oferta,
            id(20),
            variante,
            product.name,
            product.price,
            product.reference,
            product.minimum,
            product.buyers,
            product.minimum * 2,
          ],
        );
        await db.query(
          `INSERT INTO commerce.destinos_oferta (id, oferta_id, ciudad_id, modalidad_entrega, costo_envio_estimado)
          VALUES ($1, $3, $4, 'retiro', 0), ($2, $3, $4, 'envio', 10) ON CONFLICT (id) DO NOTHING`,
          [retiro, envio, oferta, city.id],
        );
        await db.query(
          `INSERT INTO commerce.versiones_oferta (id, oferta_id, numero_version, condiciones_fijadas)
          VALUES ($1, $2, 1, $3::jsonb) ON CONFLICT (id) DO NOTHING`,
          [
            version,
            oferta,
            JSON.stringify({ precio: product.price, moneda: 'BOB' }),
          ],
        );
        await db.query(
          `INSERT INTO commerce.grupos_compra (id, oferta_id, version_oferta_id, abierto_por, codigo_grupo,
          cantidad_minima_fijada, minimo_compradores_fijado, precio_fijado, abierto_en, plazo_adhesion)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now() - interval '1 hour', now() + $9::int * interval '1 day')
          ON CONFLICT (id) DO UPDATE SET abierto_en = EXCLUDED.abierto_en, plazo_adhesion = EXCLUDED.plazo_adhesion WHERE grupos_compra.estado = 'abierto'`,
          [
            grupo,
            oferta,
            version,
            id(30),
            `TAYKA-MAYOR-${index + 1}`,
            product.minimum,
            product.buyers,
            product.price,
            (index % 3) + 1,
          ],
        );
        for (const [buyer, amount] of product.shares.entries()) {
          await db.query(
            `INSERT INTO commerce.participantes_grupo (grupo_id, usuario_id, cantidad, precio_unitario_fijado,
            modalidad_entrega, ciudad_destino_id, version_condiciones_aceptada_id)
            VALUES ($1, $2, $3, $4, 'retiro', $5, $6) ON CONFLICT (grupo_id, usuario_id) DO NOTHING`,
            [grupo, id(30 + buyer), amount, product.price, city.id, version],
          );
        }
      }
    });
  }
}
