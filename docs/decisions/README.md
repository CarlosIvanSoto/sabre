# Decisiones de diseño

Las decisiones del SDK se registran como ADR y en el repo se citan por ID (`ADR-NNN`). Aquí hay un
resumen corto de cada ADR que el repo cita. La fuente completa es el wiki de diseño, que es privado.

Si citas un ADR que no está en esta lista, agrega su resumen (`ADR-NNN.md`) y su línea en el índice:
`test/adr-citations.test.ts` falla si falta el resumen.

| ADR | Título |
| - | - |
| [ADR-002](ADR-002.md) | Clientes `Sabre` y `SabreLegacy` separados, con autenticación compartida |
| [ADR-003](ADR-003.md) | Cliente HTTP y librerías XML/SOAP |
| [ADR-004](ADR-004.md) | Convenciones de nombres y versionado |
| [ADR-006](ADR-006.md) | Empaquetado: un solo paquete público, `sabre-client` |
| [ADR-007](ADR-007.md) | Estrategia de pruebas |
| [ADR-008](ADR-008.md) | Renovación del token OAuth |
| [ADR-009](ADR-009.md) | Alcance de la 0.3.0: el flujo de Air Booking |
| [ADR-010](ADR-010.md) | Configuración, logging, runtime y build |
| [ADR-011](ADR-011.md) | Manejo y mapeo de errores |
| [ADR-012](ADR-012.md) | Reintentos y backoff |
| [ADR-013](ADR-013.md) | Versión mínima de Node |
| [ADR-014](ADR-014.md) | Gestión de la reserva: Get y Cancel Booking |
| [ADR-015](ADR-015.md) | Respuesta cruda (`onRawResponse`) |
| [ADR-016](ADR-016.md) | Respuesta cruda en SOAP |
| [ADR-017](ADR-017.md) | Get Seats en el SDK |
| [ADR-018](ADR-018.md) | Sesión SOAP y colas en `SabreLegacy` |
| [ADR-019](ADR-019.md) | Cambio de horario y emisión en el SDK |
| [ADR-020](ADR-020.md) | Destino de `main` y de la implementación anterior |
| [ADR-021](ADR-021.md) | Comandos de host (`session.command`) |
| [ADR-027](ADR-027.md) | Tier 4: colas avanzadas y pendientes de la `0.5.0` |
| [ADR-028](ADR-028.md) | Colas alfabéticas en `QueueRef` |
| [ADR-029](ADR-029.md) | Request crudo (`onRawRequest`) |
| [ADR-030](ADR-030.md) | Ventas del día (`session.reporting.dailySalesSummary`) |
| [ADR-031](ADR-031.md) | Reintentos y estados inciertos de la emisión y el void |
| [ADR-033](ADR-033.md) | Búsqueda de reservas por fecha de modificación (`searchByUpdateDate`) |
| [ADR-034](ADR-034.md) | Confirmar un cambio de horario (`confirmAirSegments` y `removeAirSegments`) |
| [ADR-035](ADR-035.md) | Ruta a la 1.0 |
| [ADR-036](ADR-036.md) | Timeout por defecto |
