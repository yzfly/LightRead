import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { uiTarget, mobileUi } from '../vite.platform.ts'
const root = fileURLToPath(new URL('../', import.meta.url)).replace(/\/$/, '')
test('desktop target wins over preview preference; mobile requires an explicit build target', () => {
  assert.equal(uiTarget({}), 'desktop')
  assert.equal(uiTarget({LIGHTREAD_UI:'mobile'}), 'mobile')
  for (const platform of ['linux','windows','macos']) assert.equal(uiTarget({TAURI_ENV_PLATFORM:platform,LIGHTREAD_UI:'mobile'}),'desktop')
  for (const platform of ['android','ios']) assert.equal(uiTarget({TAURI_ENV_PLATFORM:platform}),'mobile')
})
test('App overrides reach shared imports and leave shared engines untouched', () => {
  const resolve = mobileUi(root).resolveId
  assert.equal(resolve('/src/main.ts'),root+'/src/mobile/main.ts')
  assert.equal(resolve('../composables/useReadingTimer.ts',root+'/src/views/ReaderView.vue'),root+'/src/mobile/composables/useReadingTimer.ts')
  assert.equal(resolve('../services/updater',root+'/src/views/SettingsView.vue'),root+'/src/mobile/services/updater.ts')
  assert.equal(resolve('./App.vue',root+'/src/main.ts'),root+'/src/mobile/App.vue')
  assert.equal(resolve('../services/tts',root+'/src/composables/useReadAloud.ts'),root+'/src/mobile/services/tts.ts')
  assert.equal(resolve('/src/styles/main.css'),root+'/src/mobile/styles/main.css')
  assert.equal(resolve(root+'/src/views/ReaderView.vue?vue&type=style'),root+'/src/mobile/views/ReaderView.vue?vue&type=style')
  for (const component of ['AppModal','ConfirmHost','ToastHost']) assert.equal(resolve(`../components/${component}.vue`,root+'/src/views/LibraryView.vue'),`${root}/src/mobile/components/${component}.vue`)
  assert.equal(resolve('../services/toast',root+'/src/components/BooklistImportDialog.vue'),root+'/src/mobile/services/toast.ts')
  assert.equal(resolve('../services/readerRoute',root+'/src/views/LibraryView.vue'),root+'/src/mobile/services/readerRoute.ts')
  assert.equal(resolve('../storage/types',root+'/src/services/edgeTts.ts'),null)
  assert.equal(resolve('./views/ReaderView.vue',root+'/src/mobile/App.vue'),null)
})
// 桌面与 App 分开发版 (2026-10-25): 桌面 vX.Y.Z, App app-vX.Y.Z, 两边版本号各自递增
test('desktop and App release separate version lines', () => {
  const check = (...args) => execFileSync(process.execPath,['scripts/check-release.mjs',...args],{cwd:root,stdio:'pipe'}).toString()
  const json = file => JSON.parse(readFileSync(`${root}/${file}`,'utf8'))
  const desktop = json('package.json').version
  assert.match(check('--platform','desktop','--tag',`v${desktop}`),new RegExp(desktop.replaceAll('.','\\.')))
  assert.throws(()=>check('--platform','desktop','--tag',`app-v${desktop}`))
  for (const platform of ['android','ios']) {
    const app = json(`src-tauri/tauri.${platform}.conf.json`).version
    assert.match(check('--platform',platform,'--tag',`app-v${app}`),new RegExp(app.replaceAll('.','\\.')))
    assert.throws(()=>check('--platform',platform,'--tag',`v${app}`))
  }
  assert.throws(()=>check('--platform','unknown'))
})
// 本机语音引擎库 (Qwen3-TTS 0.6B, 2026-12-10): 只进 Windows x64 与 Apple 芯片 Mac 的桌面包, 发版流程必须把它打进去
test('desktop voice engine ships with Windows x64 and Apple-silicon packages only', async () => {
  const { QTTS_DESKTOP_TARGETS, tauriConfigFor } = await import('./build-qtts-desktop.mjs')
  // 脚本能编六个桌面目标; 哪些包真的带上它, 由下面 release.yml 与 build-macos-signed.sh 的断言管
  assert.deepEqual(Object.keys(QTTS_DESKTOP_TARGETS).sort(), [
    'aarch64-apple-darwin', 'aarch64-pc-windows-msvc', 'aarch64-unknown-linux-gnu',
    'x86_64-apple-darwin', 'x86_64-pc-windows-msvc', 'x86_64-unknown-linux-gnu',
  ])
  assert.deepEqual(tauriConfigFor('x86_64-unknown-linux-gnu', '/cache/libqtts.so'), { bundle: { resources: { '/cache/libqtts.so': 'libqtts.so' } } })
  // Windows: 安装目录 (程序旁边); Mac: Contents/Frameworks (local_llm/qtts.rs 的 library_paths 在这两处找)
  assert.deepEqual(tauriConfigFor('x86_64-pc-windows-msvc', 'C:\\cache\\qtts.dll'), { bundle: { resources: { 'C:\\cache\\qtts.dll': 'qtts.dll' } } })
  assert.deepEqual(tauriConfigFor('aarch64-apple-darwin', '/cache/libqtts.dylib'), { bundle: { macOS: { frameworks: ['/cache/libqtts.dylib'] } } })
  const release = readFileSync(`${root}/.github/workflows/release.yml`, 'utf8')
  assert.match(release, /build-qtts-desktop\.mjs --target x86_64-pc-windows-msvc --tauri-config "\$RUNNER_TEMP\/tauri\.qtts\.json"/)
  assert.match(release, /args: \$\{\{ matrix\.args \}\} --config \$\{\{ runner\.temp \}\}\/tauri\.qtts\.json/)
  assert.match(release, /Contents\/Frameworks\/libqtts\.dylib/)
  const mac = readFileSync(`${root}/scripts/build-macos-signed.sh`, 'utf8')
  assert.match(mac, /build-qtts-desktop\.mjs --target "\$target" --tauri-config "\$CARGO_TARGET_DIR\/qtts\/tauri\.qtts\.json"/)
  assert.match(mac, /npx tauri build --target "\$target" \$\{config\[@\]\+"\$\{config\[@\]\}"\}/)
})
