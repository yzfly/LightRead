// 网页版扫描识别的四个文件 (src/services/pdfOcr/webPack.ts) 上传到 R2。
//   node scripts/publish-ocr-web.mjs <目录>
// 目录里放 build-ocr-web-models.py 产出的两个模型、字典, 以及
//   gzip -9n < node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm > ort-wasm-simd-threaded.wasm.gz
// 需要 CLOUDFLARE_API_TOKEN (~/.config/tokenssh-ai/cloudflare-workers-token)。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { publishImmutable } from './publish-font-mirrors.mjs'
import { packKey, WEB_OCR_PACK } from '../src/services/pdfOcr/webPack.ts'

const dir = process.argv[2]
if (!dir) throw new Error('用法: node scripts/publish-ocr-web.mjs <目录>')
const types = { gz: 'application/gzip', onnx: 'application/octet-stream', txt: 'text/plain; charset=utf-8' }
for (const file of Object.values(WEB_OCR_PACK.files)) {
  const local = file.name.replace(/-\d+\.\d+\.\d+(?=\.wasm)/, '')
  await publishImmutable(packKey(file), file, types[file.name.split('.').pop()], () => readFileSync(join(dir, local)))
}
