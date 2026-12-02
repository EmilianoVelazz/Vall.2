# Configuración · planes y simulación de pagos

Estándar: **400 MXN al mes**. Plus: **1,300 MXN al mes**. El catálogo autorizado está en `shared/billing-plans.json`, expresado en centavos. El servidor determina el importe; nunca acepta precios enviados por el navegador. Las pruebas no otorgan planes, no cobran y no crean renovaciones.

## Almacenamiento

- Desarrollo: `BILLING_STORE=local` (valor predeterminado fuera de producción), metadatos ficticios en `backend/cache/billing-demo`, archivos privados y bloqueo entre procesos. El sitio identifica claramente este almacenamiento local.
- Dokploy: `BILLING_STORE=database`, `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY` existentes. Aplicar `backend/db/migrations/027_billing_simulation.sql` a PostgreSQL, con `node scripts/apply-billing-migration.cjs` desde un entorno que tenga la conexión PostgreSQL configurada. No se admite respaldo silencioso en disco si falla la base. Producción rechaza el modo local.
- Tablas: `billing_accounts`, `billing_payment_methods`, `billing_simulations`. RLS activado, sin permisos para PUBLIC/anon/authenticated. Solo el servidor consulta los registros; cada operación filtra por SHA-256 del identificador de sesión autenticado. No hay un listado administrativo de métodos de otros usuarios.
- Los registros no contienen PAN completo, CVC/CVV, PIN, banda magnética, datos fiscales ni secretos de Stripe. Solo referencias, marca, últimos cuatro dígitos, vencimiento y resultados ficticios. El historial de simulaciones no equivale a una factura.

La migración 027 se aplicó a Dokploy el 2 de diciembre de 2026. Se comprobó acceso privado, persistencia, separación por propietario, restricción de importes e idempotencia con registros sintéticos retirados al finalizar. El entorno local de esta computadora utiliza `BILLING_STORE=database` en su configuración privada para guardar también sus simulaciones en Dokploy.

## Integración preparada con Stripe

1. Crear una cuenta de Stripe y obtener una **clave de pruebas**. Configurar `STRIPE_SECRET_KEY=sk_test_...` en el gestor de secretos/variables del servidor. No ponerla en VITE_, en Git ni en el navegador.
2. Configurar `BILLING_PUBLIC_ORIGIN=https://vallnews.com` (local: `http://localhost:5273`). Nunca se toma el dominio de retorno del contenido enviado por el usuario.
3. En Configuración → Pagos, aceptar el guardado de prueba y abrir el registro con Stripe. Se usa Checkout hospedado en modo `setup`; no se cobra. Los campos de tarjeta se introducen directamente en Stripe.
4. Al volver, el backend consulta Stripe y verifica modo de pruebas, propietario, cliente y SetupIntent confirmado antes de guardar los metadatos. El parámetro de retorno no acredita éxito por sí solo.
5. Este código **rechaza claves live**. Activar cobros reales requiere una implementación posterior de contratación, consentimiento de renovación, webhooks verificados, conciliación, cancelaciones, impuestos y condiciones comerciales. No basta cambiar la clave.

Sin una cuenta de Stripe, funcionan las tarjetas ficticias predefinidas (crédito/débito, aprobación, rechazo y autenticación). No se presenta un formulario propio para introducir tarjetas reales.

## Verificación

`node scripts/test-billing.cjs` comprueba privacidad, aislamiento, importes, persistencia e idempotencia sin contactar al proveedor ni enviar cargos. Los controles de esta implementación reducen la exposición; no constituyen una certificación PCI ni una garantía absoluta de seguridad.

`node scripts/test-billing-ui.cjs` verifica planes, consentimiento, simulación, recarga, cambio de usuario y diseño móvil con almacenamiento ficticio aislado. Requiere ejecutar `npm run build` primero.

`node --use-system-ca scripts/test-billing-database.cjs --dokploy` comprueba expresamente la integración remota con datos sintéticos y limpia sólo sus UUID al terminar. No consulta perfiles ni registros de otros propietarios.

Referencias oficiales: https://docs.stripe.com/payments/save-and-reuse?platform=web&ui=stripe-hosted · https://docs.stripe.com/security/guide · https://docs.stripe.com/testing
