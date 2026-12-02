# HarmoGym Studio

Analiza el **enunciado** del bajo-tiple en MusicXML sin comprimir. Selecciona las líneas dadas y la tonalidad inicial. Studio genera un informe textual con compases y pulsos. Se ejecuta en el navegador y lee los archivos localmente.

## Desarrollo

El motor de HarmoGym se incorpora como submódulo fijado a una revisión. Para descargarlo se necesita acceso al repositorio privado `enavcap/HarmoGym` y autenticación de GitHub configurada en Git. Después de clonar Studio, ejecuta:

```sh
git submodule update --init
npm ci
npm test
npm run dev
npm run build
```

La entrada de desarrollo es `app.html`. La compilación genera un `dist/index.html` autónomo. Para actualizar la publicación, copia ese archivo a `index.html` en la raíz y confirma el cambio en `main`. El flujo de Pages publica ese archivo sin descargar el submódulo. El HTML público incorpora las partes del motor que ejecuta el navegador.

El motor de HarmonyFinder prepara el MusicXML como edición, aplica su perfil de grabado a Verovio 6.3.0 y ejecuta sus ajustes sobre el SVG. El navegador carga las versiones fijadas del motor desde jsDelivr al abrir la primera partitura y procesa el MusicXML localmente. Los pentagramas añadidos muestran el encaje candidato y los acordes candidatos por negra y en las subdivisiones que aportan indicios de cambio armónico. Las llegadas tonales locales se señalan como hipótesis.

La forma se aproxima a partir de tramos separados por pausas, calderones y barras dobles. La búsqueda de reexposición parte del primer motivo y extiende cada coincidencia de ritmo e intervalos hasta la primera divergencia. La reexposición superpone el bajo inicial, con sus alturas y duraciones escritas, en distintos puntos del tiple dado que coinciden métricamente. El análisis armónico ordena tríadas, séptimas de dominante e inversiones según las voces dadas, el contexto y la continuación. Usa las armaduras, las sensibles y el apoyo cadencial para identificar posibles tonicizaciones. El núcleo tonal es el de HarmoGym.

Los cinco ejemplos de Barrio realizados por Larrinoa orientan los criterios de aceptación. Esta primera versión se prueba con casos mínimos de software. Queda por cotejar el análisis con las realizaciones originales en MusicXML. [El arte del bajo tiple (I)](https://contrapuntopasoapaso.wordpress.com/2021/02/24/el-arte-del-bajo-tiple-i/)

Las apoyaturas escritas se conservan como indicios sin duración métrica. El informe contrasta sus grafías con la nota principal y con la armadura o la llegada cadencial próxima.

Las alteraciones se interpretan con la sonoridad anterior y la resolución siguiente. Una dominante secundaria se cifra respecto de la tonalidad vigente. Una modulación probable requiere indicios que se sostengan tras la primera llegada.
