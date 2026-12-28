import { rmSync } from 'node:fs';
import { defineConfig, type Options } from 'tsup';

// Se limpia aquí y no con `clean`: las dos compilaciones corren a la vez sobre dist/ y una podría borrar
// lo que ya escribió la otra.
rmSync('dist', { recursive: true, force: true });

const common: Options = { format: ['esm'], platform: 'neutral', target: 'es2022', sourcemap: true };

export default defineConfig([
  // `sabre-client` y `sabre-client/anonymize`: un archivo por módulo de src/ (#324). Con un solo
  // dist/index.js, importar una utilidad chica metía el SDK en el bundle del navegador, porque los bundlers
  // descartan archivos enteros con `sideEffects: false`, pero no el código con efectos al cargar que quede
  // dentro de uno. `npm run size:check` lo comprueba.
  {
    ...common,
    entry: ['src/*.ts', 'src/!(testing)/**/*.ts', 'src/testing/anonymize.ts'],
    bundle: false,
  },
  // `sabre-client/testing` (el fake de colas) sigue en un solo archivo, con sus fixtures JSON dentro. No
  // exporta ninguna clase de error, así que no hay dos copias de una misma clase entre las entradas.
  {
    ...common,
    entry: { testing: 'src/testing/index.ts' },
    splitting: false,
    // Los .d.ts de las tres entradas salen juntos y agrupados. `stripInternal` saca de ellos lo marcado
    // `@internal` (#322): los constructores y métodos con los que el SDK arma sus clases, que exponían el
    // transporte. El JavaScript no cambia.
    dts: {
      entry: { index: 'src/index.ts', testing: 'src/testing/index.ts', anonymize: 'src/anonymize/index.ts' },
      compilerOptions: { stripInternal: true },
    },
  },
]);
