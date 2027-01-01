import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PDFJS_ASSET_DIRS = ['cmaps', 'standard_fonts', 'wasm', 'iccs']

const MIME_TYPES = {
  '.wasm': 'application/wasm',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.bcmap': 'application/octet-stream',
  '.icc': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.gz': 'application/gzip',
}

function sendStaticFile(req, res, targetPath) {
  let stat
  try {
    stat = fs.statSync(targetPath)
  } catch {
    res.statusCode = 404
    res.end('Not Found')
    return
  }

  if (!stat.isFile()) {
    res.statusCode = 404
    res.end('Not Found')
    return
  }

  const ext = path.extname(targetPath).toLowerCase()
  res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream')
  res.setHeader('Content-Length', stat.size)

  if (req.method === 'HEAD') {
    res.statusCode = 200
    res.end()
    return
  }

  const stream = fs.createReadStream(targetPath)
  stream.on('error', (error) => {
    console.error('Failed to stream static asset:', error)
    if (!res.headersSent) {
      res.statusCode = 500
    }
    res.end('Internal Server Error')
  })
  stream.pipe(res)
}

function pdfjsLocalAssetsPlugin() {
  const pdfjsRoot = path.resolve(__dirname, 'node_modules/pdfjs-dist')
  const existingDirs = PDFJS_ASSET_DIRS.filter((dir) =>
    fs.existsSync(path.join(pdfjsRoot, dir)),
  )
  let resolvedConfig = null

  return {
    name: 'pdfjs-local-assets',
    configResolved(config) {
      resolvedConfig = config
    },
    configureServer(server) {
      const basePrefix = server.config.base.endsWith('/')
        ? server.config.base
        : `${server.config.base}/`
      const routePrefix = `${basePrefix}pdfjs/`

      server.middlewares.use((req, res, next) => {
        if (!req.url || (req.method !== 'GET' && req.method !== 'HEAD')) {
          next()
          return
        }

        const rawPath = req.url.split('?')[0].split('#')[0]
        if (!rawPath.startsWith(routePrefix)) {
          next()
          return
        }

        let relativeAssetPath
        try {
          relativeAssetPath = decodeURIComponent(
            rawPath.slice(routePrefix.length),
          )
        } catch {
          res.statusCode = 400
          res.end('Bad Request')
          return
        }

        const slashIndex = relativeAssetPath.indexOf('/')
        if (slashIndex <= 0) {
          res.statusCode = 404
          res.end('Not Found')
          return
        }

        const dirName = relativeAssetPath.slice(0, slashIndex)
        const fileSubPath = relativeAssetPath.slice(slashIndex + 1)
        if (!existingDirs.includes(dirName) || !fileSubPath) {
          res.statusCode = 404
          res.end('Not Found')
          return
        }

        const dirRoot = path.resolve(pdfjsRoot, dirName)
        const targetPath = path.resolve(dirRoot, fileSubPath)
        if (!targetPath.startsWith(`${dirRoot}${path.sep}`)) {
          res.statusCode = 403
          res.end('Forbidden')
          return
        }

        sendStaticFile(req, res, targetPath)
      })
    },
    writeBundle(outputOptions) {
      const outDir =
        outputOptions.dir ||
        path.resolve(
          resolvedConfig?.root || __dirname,
          resolvedConfig?.build?.outDir || 'dist',
        )

      for (const dirName of existingDirs) {
        const srcDir = path.join(pdfjsRoot, dirName)
        const destDir = path.join(outDir, 'pdfjs', dirName)
        fs.cpSync(srcDir, destDir, { recursive: true })
      }
    },
  }
}

function tesseractLocalAssetsPlugin() {
  const workerPath = path.resolve(
    __dirname,
    'node_modules/tesseract.js/dist/worker.min.js',
  )
  const coreRoot = path.resolve(__dirname, 'node_modules/tesseract.js-core')
  const langFiles = {
    'tam.traineddata.gz': path.resolve(
      __dirname,
      'node_modules/@tesseract.js-data/tam/4.0.0_best_int/tam.traineddata.gz',
    ),
    'eng.traineddata.gz': path.resolve(
      __dirname,
      'node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
    ),
  }
  let resolvedConfig = null

  return {
    name: 'tesseract-local-assets',
    configResolved(config) {
      resolvedConfig = config
    },
    configureServer(server) {
      const basePrefix = server.config.base.endsWith('/')
        ? server.config.base
        : `${server.config.base}/`
      const routePrefix = `${basePrefix}tesseract/`

      server.middlewares.use((req, res, next) => {
        if (!req.url || (req.method !== 'GET' && req.method !== 'HEAD')) {
          next()
          return
        }

        const rawPath = req.url.split('?')[0].split('#')[0]
        if (!rawPath.startsWith(routePrefix)) {
          next()
          return
        }

        let relativePath
        try {
          relativePath = decodeURIComponent(rawPath.slice(routePrefix.length))
        } catch {
          res.statusCode = 400
          res.end('Bad Request')
          return
        }

        if (relativePath === 'worker.min.js') {
          sendStaticFile(req, res, workerPath)
          return
        }

        if (relativePath.startsWith('core/')) {
          const coreFile = relativePath.slice('core/'.length)
          if (!coreFile) {
            res.statusCode = 404
            res.end('Not Found')
            return
          }
          const targetPath = path.resolve(coreRoot, coreFile)
          if (!targetPath.startsWith(`${coreRoot}${path.sep}`)) {
            res.statusCode = 403
            res.end('Forbidden')
            return
          }
          sendStaticFile(req, res, targetPath)
          return
        }

        if (relativePath.startsWith('lang/')) {
          const langFile = relativePath.slice('lang/'.length)
          const targetPath = Object.hasOwn(langFiles, langFile)
            ? langFiles[langFile]
            : null
          if (!targetPath) {
            res.statusCode = 404
            res.end('Not Found')
            return
          }
          sendStaticFile(req, res, targetPath)
          return
        }

        res.statusCode = 404
        res.end('Not Found')
      })
    },
    writeBundle(outputOptions) {
      const outDir =
        outputOptions.dir ||
        path.resolve(
          resolvedConfig?.root || __dirname,
          resolvedConfig?.build?.outDir || 'dist',
        )

      const tesseractOutDir = path.join(outDir, 'tesseract')
      fs.mkdirSync(tesseractOutDir, { recursive: true })

      if (fs.existsSync(workerPath)) {
        fs.copyFileSync(workerPath, path.join(tesseractOutDir, 'worker.min.js'))
      }

      if (fs.existsSync(coreRoot)) {
        fs.cpSync(coreRoot, path.join(tesseractOutDir, 'core'), {
          recursive: true,
        })
      }

      const langOutDir = path.join(tesseractOutDir, 'lang')
      fs.mkdirSync(langOutDir, { recursive: true })
      for (const [fileName, srcPath] of Object.entries(langFiles)) {
        if (fs.existsSync(srcPath)) {
          fs.copyFileSync(srcPath, path.join(langOutDir, fileName))
        }
      }
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    pdfjsLocalAssetsPlugin(),
    tesseractLocalAssetsPlugin(),
  ],
  server: {
    host: 'localhost',
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
        timeout: 60000,
        proxyTimeout: 60000,
      },
    },
  },
})
