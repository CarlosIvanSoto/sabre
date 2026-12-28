# CLAUDE.md — sabre-client

SDK de TypeScript para las APIs de Sabre, construido a partir del wiki de diseño
`~/Obsidian/sabre-wiki`. Desde `0.3.0` es la rama `main` del repo. Nació como una
reescritura desde cero, guiada solo por el wiki; la comparación con la implementación
anterior está en `wiki/proyectos/sabre-client/comparaciones/rewrite-vs-main.md`.

## Fuente de verdad

- Diseño y decisiones: `~/Obsidian/sabre-wiki/wiki/proyectos/sabre-client/decisiones/` (ADRs en
  estado `decidido`). Es la fuente completa.
- En el repo, las decisiones se citan por ID (`ADR-NNN`), nunca por ruta del wiki. `docs/decisions/`
  tiene un resumen de cada ADR que el repo cita: si citas uno nuevo, agrega su resumen.
- Planes y fases: las páginas `tipo: plan` de `~/Obsidian/sabre-wiki/wiki/proyectos/sabre-client/planes/`.
- Request/response y errores: `~/Obsidian/sabre-wiki/wiki/entities/` y `wiki/concepts/`.
- Si el wiki no responde algo, no se inventa: se pregunta al usuario o se abre un issue
  de tipo `decisión` o `fuente`.

## Implementación anterior (`0.2.x`)

- Vive en la rama `legacy/0.2` (tag `legacy-0.2-final`) y en `archive/wip-2026-07`, sin
  historial común con `main`. Ver ADR-020.
- Se puede leer como referencia, pero no se fusiona en bloque: cada pieza que se rescate
  entra por un issue propio, con su fuente en el wiki.

## Seguimiento

- Las tareas son issues de GitHub (`CarlosIvanSoto/sabre`), con el milestone del plan que
  corresponda, creados con la plantilla `.github/ISSUE_TEMPLATE/tarea.md`.
- Lo que se descubra al implementar vuelve al wiki, a la página de la entidad o del ADR
  afectado, siguiendo las convenciones de `sabre-wiki/CLAUDE.md`.

## Superficie pública y empaquetado

- `etc/*.api.md` son los reportes de API Extractor de las tres entradas (`sabre-client`,
  `/testing`, `/anonymize`). La CI falla si la API cambia y el reporte no. Si el cambio es
  intencional: `npm run api:update` y subir los reportes en el mismo PR.
- Todo símbolo que aparezca en una firma pública se exporta o se saca de la firma: si no,
  `ae-forgotten-export` hace fallar `api:check` y también `api:update`. Lo que arma el SDK por dentro se marca
  `@internal`, y `stripInternal` (`tsup.config.ts`) lo saca de los `.d.ts` (#322).
- `npm run lint:package` corre `publint` y `attw` sobre el tarball. Usa el perfil `esm-only`
  porque el paquete es solo ESM por decisión (ADR-010: build ESM,
  CJS descartado por ahora).

## Git

- Rama de integración y por defecto: `main`. El flujo está en el skill `git-flow`.
- Commits en Conventional Commits, sin líneas `Co-Authored-By` ni atribución a IA.
