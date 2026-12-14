# Datos inteligentes de VALLNews

## Adjuntos temporales de ORION

En Vercel, los adjuntos de ORION se guardan en la tabla privada
`chat_attachments` para que cualquier instancia pueda recuperarlos durante los
30 minutos de vigencia. La función de escritura también aplica las cuotas por
usuario y globales de forma atómica, tanto con PostgreSQL como con Supabase REST.
Antes de desplegar esta versión, aplica las migraciones PostgreSQL 028 y 029:

```powershell
npm run db:migrate:chat-attachments -- --apply
```

También se pueden ejecutar `migrations/028_chat_attachments.sql` y
`migrations/029_chat_attachment_atomic_put.sql` en Supabase. La tabla y la
función RPC solo permiten acceso al rol privado `service_role`; el propietario se
guarda como hash y cada solicitud de análisis vuelve a validar que los
adjuntos pertenezcan a la cuenta autenticada. En desarrollo local se mantiene
la caché temporal en memoria. Si un archivo venció o no se puede recuperar, la
API rechaza la solicitud y pide volver a adjuntarlo; no continúa con un análisis
sin esos datos. En otros despliegues con varias instancias, configura
`VALL_CHAT_ATTACHMENT_STORE=database` y usa la misma conexión PostgreSQL/Supabase.

## Historial de informes en Vercel

La migración `021_report_history_editions.sql` crea el archivo privado e
inmutable de cortes. Vercel lo consulta y escribe en Supabase/PostgreSQL,
compartiendo los mismos informes entre las funciones HTTP y los cron. El
almacenamiento local se conserva para desarrollo; `/tmp` no se usa como
respaldo duradero del historial en Vercel.

Antes de desplegar esta versión, aplica la migración con una conexión
PostgreSQL administrativa:

```powershell
node scripts/apply-report-history-migration.cjs --apply
```

También se puede ejecutar el SQL en el editor de Supabase. El servidor utiliza
la conexión PostgreSQL existente o `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY`.
Los clientes públicos no tienen acceso a la tabla. Si el almacén compartido
falla, la API informa que el historial no está disponible; no devuelve un
archivo local vacío como si fuera el historial completo. Los cortes antiguos
que sólo existían en una instancia temporal desaparecida no se reconstruyen.

La migración `migrations/001_ai_intelligence_schema.sql` prepara MariaDB para:

1. `market_*` y `economic_*`: series numéricas verificables.
2. `knowledge_*`: documentos, fragmentos RAG y eventos.
3. `prediction_*`: pronósticos reproducibles y evaluación contra resultados reales.
4. `ai_queries` y `ai_feedback`: medición de relevancia, exactitud y utilidad.

Los precios y tasas se consultan desde las tablas de series, no desde embeddings.
Los embeddings de `knowledge_chunks.embedding` se almacenan como arreglos
`float32` en `LONGBLOB`, porque MariaDB 10.4 no incluye un tipo vectorial ni
índices ANN nativos. La búsqueda inicial puede combinar `FULLTEXT` con similitud
calculada en la aplicación.

La migración es idempotente: conserva las tablas existentes y registra su versión
en `schema_migrations`.

La migración `002_rag_quality_and_observability.sql` agrega:

- hashes y puntuaciones de calidad por fragmento;
- etiquetas temáticas y relaciones documento-etiqueta;
- cursores incrementales por fuente y trabajo;
- incidencias de calidad de datos;
- evidencia exacta utilizada por cada respuesta;
- índices compuestos para históricos, documentos, eventos y consultas;
- vistas `market_data_coverage`, `source_ingestion_health`,
  `rag_content_inventory` y `ai_quality_dashboard`.

## Carga incremental

Con el backend local iniciado, ejecutar desde la raíz del proyecto:

```powershell
npm run db:migrate
npm run ingest:data
```

El proceso actualiza observaciones existentes, agrega fechas nuevas y evita
duplicar documentos o eventos. Cada intento queda auditado en `ingestion_runs`.
Carga históricos de mercado y commodities, indicadores económicos, las páginas
temáticas propias fragmentadas para RAG y noticias/eventos de las APIs configuradas.

Variables opcionales: `VALL_API_BASE`, `DB_HOST`, `DB_PORT`, `DB_USER`,
`DB_PASSWORD` y `DB_NAME`. Los valores predeterminados usan XAMPP local y `vall_`.

## Recuperación RAG

El chat usa la estrategia `hybrid_lexical_mmr_v2`:

- expande términos financieros y económicos relacionados;
- recupera candidatos con los índices `FULLTEXT`;
- reordena por coincidencia, cobertura temática, confianza, vigencia y prioridad VALLNews;
- diversifica documentos para evitar fragmentos o noticias repetidos;
- separa series verificadas, indicadores, documentos y eventos;
- excluye noticias actuales de consultas históricas puramente cuantitativas;
- identifica cada evidencia con referencias `M`, `I`, `E` o `N`.

Las respuestas devuelven `queryId`, `evidenceCount`, `citations` y
`retrievalStrategy`. La retroalimentación autenticada se registra mediante
`POST /api/ai-feedback`, asociada únicamente a consultas del mismo usuario.

## Gráficas verificadas

Cuando el usuario solicita una gráfica, el servidor aplica una política
determinista:

- identifica activos, indicadores y periodo;
- consulta las observaciones guardadas en MariaDB;
- agrega series diarias a promedios mensuales;
- usa índice base 100 para comparar activos con escalas incompatibles;
- reemplaza cualquier gráfica del modelo por la serie verificada;
- si no existen al menos dos puntos compatibles, no grafica y lo informa.

Los históricos disponibles incluyen diez años de USD/MXN, activos de mercado,
inflación, TIIE y CETES. Para actualizar únicamente Banxico:

```powershell
node scripts/ingest-intelligence.cjs --only=banxico
```

## Pronóstico numérico verificable

Después de aplicar `007_forecasting_supabase.sql` en el editor SQL de Supabase,
se puede entrenar un pronóstico de un paso directamente contra Supabase:

```powershell
npm run train:forecast -- --symbol=USDMXN=X --interval=1d
```

El backend requiere `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY` en `.env.local`;
la clave publicable del navegador no tiene permiso para escribir estas tablas.
El modelo descarga el histórico de Yahoo Finance, usa solo rezagos, se evalúa con validación temporal
walk-forward y se compara contra el baseline de repetir el último valor. La
ejecución queda registrada en `forecast_runs`; solo crea una predicción pública
si el MAE mejora el baseline en al menos 2 %. Las predicciones vencidas se
evalúan automáticamente contra la siguiente observación real disponible.
