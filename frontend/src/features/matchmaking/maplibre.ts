// The map library with its stylesheet and its worker. `location-map.ts` reaches this file through
// `import()` alone, which keeps all three out of the app's first bundle.
import { setWorkerUrl } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
// `?worker&url` has Vite emit the worker as a `.js` file. As a plain asset it would keep its
// `.mjs` name, which nginx serves as `application/octet-stream`, and no browser runs that.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'

// The library looks for its worker next to its own file, where a bundle does not put it.
setWorkerUrl(workerUrl)

export { Map, NavigationControl } from 'maplibre-gl'
