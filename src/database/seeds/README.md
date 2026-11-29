# Seeds

`MarketplaceSeeder` usa `typeorm-extension` y las tablas existentes de geografía, catálogo, identidad y comercio. Carga cinco ofertas con fotografías en Tecnología, Hogar y limpieza y Despensa familiar, además de proveedores, destinos de La Paz, salas y participaciones iniciales.

Aplica `pnpm migration:run` en la base de desarrollo y luego ejecuta `pnpm seed:run`. El seeder usa UUID fijos y una transacción. Se puede volver a ejecutar para renovar plazos sin duplicar los productos ni las participaciones existentes. Las fotos se sirven desde `public/demo` en `frontend-tayka`.
