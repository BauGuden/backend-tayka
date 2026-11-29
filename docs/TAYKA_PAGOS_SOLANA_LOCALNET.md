# Pagos de compras colectivas en Solana Localnet

TAYKA reserva las unidades al registrar una participación con sesión y billetera verificada. Durante la adhesión, una participación activa puede pagar por anticipado. Al alcanzar los mínimos de unidades y compradores reservados, el lote abre la etapa de pago y cierra nuevas reservas. Se conserva un plazo de pago futuro ya configurado. En los demás casos, el plazo es de 24 horas desde que se abre esta etapa.

NestJS acredita cada cobro con una transacción exitosa y finalizada en Localnet. Cuando las unidades y compradores **pagados** alcanzan sus mínimos, el lote pasa a `listo_para_compra` y se crea la orden mayorista con los participantes que pagaron. Si vence el plazo, TAYKA resuelve los intentos en tránsito antes del cierre. Si los mínimos pagados siguen incompletos, cancela el lote y devuelve los cobros acreditados, incluidos los anticipos. El importe se devuelve a la dirección del cobro original y la tesorería paga la comisión del reembolso. La comisión del cobro original la paga el comprador.

## 1. Validador y billeteras

Ejecuta estos pasos en Bash de Linux o WSL. En Windows, con el CLI instalado en WSL, ejecuta también NestJS en WSL para que comparta el RPC de loopback. Puedes abrir el frontend en el navegador de Windows.

```bash
umask 077
export TAYKA_LOCALNET_DIR="$HOME/.local/share/tayka-localnet"
mkdir -p "$TAYKA_LOCALNET_DIR"

solana-test-validator --ledger "$TAYKA_LOCALNET_DIR/ledger" --bind-address 127.0.0.1
```

Deja abierto el validador. Usa el mismo ledger para conservar saldos, historial e identidad. Usa `--reset` únicamente con un ledger desechable sin obligaciones pendientes en TAYKA.

Abre otra terminal y exporta la misma variable.

```bash
curl -fsS http://127.0.0.1:8899 -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}'

umask 077
for nombre in comprador-a comprador-b tesoreria; do
  archivo="$TAYKA_LOCALNET_DIR/$nombre.json"
  if [ ! -e "$archivo" ]; then
    solana-keygen new --no-bip39-passphrase --silent --outfile "$archivo"
  fi
done

solana airdrop 10 --url localhost "$(solana-keygen pubkey "$TAYKA_LOCALNET_DIR/comprador-a.json")"
solana airdrop 10 --url localhost "$(solana-keygen pubkey "$TAYKA_LOCALNET_DIR/comprador-b.json")"
solana airdrop 1 --url localhost "$(solana-keygen pubkey "$TAYKA_LOCALNET_DIR/tesoreria.json")"
solana-keygen pubkey "$TAYKA_LOCALNET_DIR/tesoreria.json"
```

`getHealth` debe devolver `"result":"ok"`. Usa las direcciones y saldos de Localnet. Una dirección pública de Phantom puede recibir SOL en el validador. Para probar devoluciones, configura una dirección de tesorería cuyo keypair puedas cargar en el backend. Guarda los archivos en un directorio privado fuera de ambos repositorios. [Validador de Anza](https://docs.anza.xyz/cli/examples/test-validator)

## 2. NestJS, PostgreSQL y Next.js

En `backend`, conserva tus datos de conexión PostgreSQL y de Google OAuth. Aplica las migraciones antes de arrancar. Ajusta las siguientes variables en el `.env` local o expórtalas para la sesión.

```dotenv
NODE_ENV=development
DATABASE_ENABLED=true
DB_SYNCHRONIZE=false
PORT=3000
FRONTEND_URL=http://localhost:3001
CORS_ORIGINS=http://localhost:3001
SOLANA_PAYMENTS_ENABLED=true
SOLANA_RPC_URL=http://127.0.0.1:8899
SOLANA_TREASURY_ADDRESS=<salida-de-solana-keygen-pubkey>
SOLANA_TEST_LAMPORTS_PER_BOB=1000000
SOLANA_TREASURY_KEYPAIR_PATH=/home/tu_usuario/.local/share/tayka-localnet/tesoreria.json
```

```bash
pnpm install
pnpm migration:run
pnpm start:dev
```

En `frontend`, ejecuta `pnpm install` y `pnpm dev`. Abre [TAYKA](http://localhost:3001) y [Swagger](http://localhost:3000/api/v1/docs). Para acceder con Google, conserva `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` y la URI de retorno existente. El servidor desactiva el flujo Localnet en producción aunque el flag esté en `true`.

Con la tasa de ejemplo, Bs 19,80 son 19.800.000 lamports o 0,0198 SOL de prueba. El total incluye los cargos fijados de la participación. El cálculo usa enteros y redondea hacia arriba si queda una fracción de lamport. Si la oferta ya está en SOL, la conversión es de 1.000.000.000 lamports por SOL. Cada intento conserva su tasa e importe. La comisión se muestra por separado.

El backend comprueba salud, identidad y génesis del validador. La primera preparación vincula el lote con ese ledger y con la tesorería. Si el RPC se interrumpe o cambia de identidad, los intentos inciertos quedan pendientes hasta restaurar el ledger original con su historial. Un reembolso sin keypair correspondiente o con saldo insuficiente conserva su estado pendiente y muestra el motivo.

## 3. Compra colectiva y firmador local

Desde **Compra colectiva** o **Mi cuenta**, revisa tu importe, la comisión estimada, la fecha límite y el destino de un eventual reembolso. Phantom solo aparece para firmar si anuncia `solana:localnet` y admite el formato de la transacción. La documentación de la extensión lista Devnet y Testnet y descarta redes personalizadas. La firma del mensaje de vinculación de una billetera sigue disponible con el flujo existente. [Integración de Phantom](https://docs.phantom.com/solana/integrating-phantom) · [Redes de prueba](https://help.phantom.com/articles/5997313271699) · [Redes personalizadas](https://help.phantom.com/articles/46595961428627)

Si la extensión no admite Localnet, usa el firmador del backend con una cuenta de prueba y su keypair. Obtén el valor de la cookie local `tayka_sesion` en las herramientas de desarrollo del navegador y léelo sin imprimirlo en la terminal. Trátalo como una credencial temporal. Para la prueba automatizada de abajo, el fixture proporciona las sesiones de ambas cuentas.

```bash
read -rsp 'Valor de la sesión local de TAYKA: ' TAYKA_SESSION
export TAYKA_SESSION
# Vincula la dirección si todavía no está verificada en Mi cuenta.
pnpm pago:local vincular "$TAYKA_LOCALNET_DIR/comprador-a.json"
# Registra la participación en Compra colectiva y firma su pago.
pnpm pago:local <uuid-del-lote> "$TAYKA_LOCALNET_DIR/comprador-a.json"
unset TAYKA_SESSION
```

El CLI recupera la preparación vigente, muestra el importe y firma con el keypair local. Envía los bytes firmados al backend. La UI consulta el estado periódicamente y muestra **Pago confirmado** después de la conciliación de NestJS. Para inspeccionar una firma del ledger, ejecuta `solana confirm --verbose --url localhost <firma>`.

## 4. Endpoints de pago

Todas las rutas usan la sesión existente. Los `POST` requieren el origen de frontend configurado. El prefijo por defecto es `/api/v1/commerce/grupos/{id}/mi-pago`.

| Método | Ruta | Resultado |
|---|---|---|
| POST | `/preparar` | Mensaje sin firma, origen, tesorería, tasa, importe, referencia, blockhash, última altura válida y plazo. `direccion` selecciona una billetera verificada cuando una participación anterior todavía no tiene origen fijado. |
| POST | `/enviar` | Recibe `intentoId` y `transaccion` en base64. Verifica el mensaje exacto y guarda firma y bytes antes del RPC. Un reintento con el mismo identificador reutiliza esos bytes. |
| GET | Ruta base | Estado privado del cobro y del reembolso. |
| POST | `/conciliar` | Ejecuta la misma conciliación que el proceso automático para el lote del participante. Respeta los mínimos, los plazos y los intentos en tránsito. |

`/progreso` devuelve unidades y compradores reservados y pagados. Los lotes de Localnet conservan el progreso registrado al cierre, incluidos los cobros posteriormente reembolsados. La referencia es una cuenta de solo lectura de la instrucción de transferencia. La conciliación compara el mensaje en cadena con el mensaje autorizado, incluidos emisor, tesorería, importe y referencia. Busca una transacción anterior por firma o referencia antes de vencer o reemplazar un intento. [Referencia de Solana Pay](https://docs.solanapay.com/spec) · [RPC getTransaction](https://solana.com/developers/docs/rpc/http/gettransaction)

## 5. Prueba reproducible con dos compradores

Usa una base de pruebas en el PostgreSQL existente. Aplica las migraciones y arranca NestJS con `NODE_ENV=test`, `DATABASE_ENABLED=true` y las variables de Solana del apartado 2. Configura las mismas variables en la terminal de pruebas. El fixture crea cuentas y sesiones temporales, verifica las direcciones mediante los endpoints existentes y deja los dos lotes vacíos.

```bash
export NODE_ENV=test DATABASE_ENABLED=true SOLANA_PAYMENTS_ENABLED=true
export SOLANA_TREASURY_ADDRESS="$(solana-keygen pubkey "$TAYKA_LOCALNET_DIR/tesoreria.json")"
# Usa un nombre nuevo para cada fixture.
pnpm seed:localnet "$TAYKA_LOCALNET_DIR/comprador-a.json" \
  "$TAYKA_LOCALNET_DIR/comprador-b.json" "$TAYKA_LOCALNET_DIR/fixture.json"

pnpm test:localnet "$TAYKA_LOCALNET_DIR/fixture.json"
```

La prueba registra un anticipo de dos unidades, hace tres envíos concurrentes de los mismos bytes, rechaza una transacción alterada, registra el segundo pago y comprueba la orden y las asignaciones. Para el segundo lote fuerza el vencimiento en la base de prueba después de enviar el anticipo. Consulta el estado `finalized` y comprueba el saldo de tesorería y las filas de cobro, orden y devolución.

## Evidencia del 29 de noviembre de 2026

Prueba en Linux con Agave 4.4.1, Node.js 24 y PostgreSQL local. El lote `551a7795-5c0a-4047-a3e4-f0471cf207d2` terminó con 4 unidades, 2 compradores pagados, 1 orden, 2 asignaciones y 2 cobros. El lote `36d7adc7-5e59-4965-b666-92f6c25e99e9` terminó cancelado, con 1 reembolso y 1 transferencia de salida. Todas las firmas siguientes devolvieron `finalized` con ejecución exitosa.

| Movimiento | Firma Localnet |
|---|---|
| Anticipo del lote completado | `P2v5GxTY6XCNXK2FyzJ9jKpCcSS4uXtnAaxN24mxdmj5BbNEbx4biTAfPptCXhfNPc2e25UZUzgVc8ZHvj3gLH5` |
| Segundo pago del lote completado | `BDpskchV53RR7wDL5EHQhTRVqPWZw1Jgt27nTNtSc8D1hdVwA9hzy98c4YG8qeEuHgt8S5HRTtVUX7DH8LaEFLG` |
| Anticipo del lote vencido | `5fkuDUnRNaDsjbF1iNME2Yzak3JTCWmYh4vUnB5WcBxGhcnJn5T5mjV7FbiXUYHvVXSgwV58t8GWSWXuDajza7qR` |
| Reembolso | `2TfzSzmjQHezGs4Z6P5knyN2n3GAj6EoczbjhcaANT9scroSVXSyEmV2KvwFazrLx3wYWVwNBofX8t96WAPsyiNd` |

La tesorería pasó de 1.000.000.000 a 1.039.600.000 lamports tras los dos cobros y terminó en 1.039.595.000 lamports tras devolver el importe del lote vencido y cubrir 5.000 lamports de comisión.

En una segunda prueba, un proxy local interrumpió el envío RPC después de guardar la transacción firmada. NestJS se reinició con el RPC restaurado y el mismo intento se finalizó con la firma `2gVW8yB74NgQU9Z443jpJkYguiLyEbF4ZosSzQkuCtuHu83Yd1bB3HzrvkpepVxGo4FTNQY2DuNF88wHJWfgrFsi`. Un reembolso quedó pendiente con el motivo «Falta el keypair local de la tesorería» y se finalizó al reiniciar con el firmante configurado. Se verificaron respuestas HTTP 503 con otro validador, sin RPC disponible y en producción.

En Chromium, Compra colectiva se actualizó de pendiente de firma a pago confirmado sin recargar. Mi cuenta mostró los estados pendiente, enviado y confirmado del reembolso. Se revisaron escritorio y un ancho de 360 px. También se registró una tienda y se publicó un producto con los endpoints existentes. La prueba real usó sesiones temporales y el firmador CLI. La extensión de Phantom y el OAuth real de Google no estaban disponibles en este entorno.
