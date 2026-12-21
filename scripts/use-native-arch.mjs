// Swap the native parts of node_modules for another CPU architecture of the same OS, so one
// machine can package the app for both (CI builds the Intel macOS app on an Apple Silicon runner).
//
//   node scripts/use-native-arch.mjs x64
//
// It replaces:
// - dugite's bundled Git (downloaded again for that architecture, checksum verified by dugite)
// - the terminal's pseudo-terminal module (@lydell/node-pty-<os>-<arch>)
// - the file watcher's binary (@parcel/watcher-<os>-<arch>)
// The npm packages come from the registry as published tarballs (npm pack), at the versions the
// installed parent packages ask for. Run it after `npm ci` and `npm run build`: the build tools
// themselves stay native to this machine.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const arch = process.argv[2]
if (!['x64', 'arm64'].includes(arch)) {
  console.error('Usage: node scripts/use-native-arch.mjs <x64|arm64>')
  process.exit(2)
}
const platform = process.platform
if (platform !== 'darwin') {
  // Windows and Linux are built on runners of the target architecture.
  console.error(`Only needed (and only tested) on macOS, not ${platform}.`)
  process.exit(2)
}
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const root = process.cwd()
const nm = (...p) => join(root, 'node_modules', ...p)
const json = (p) => JSON.parse(readFileSync(p, 'utf8'))

/** Replace node_modules/<name> with the published package <name>@<version>. */
function install(name, version) {
  const dir = mkdtempSync(join(tmpdir(), 'native-'))
  const [{ filename: out }] = JSON.parse(execFileSync(npm, ['pack', `${name}@${version}`, '--pack-destination', dir, '--json'], { encoding: 'utf8' }))
  const target = nm(...name.split('/'))
  rmSync(target, { recursive: true, force: true })
  mkdirSync(target, { recursive: true })
  execFileSync('tar', ['-xzf', join(dir, out), '-C', target, '--strip-components=1'])
  rmSync(dir, { recursive: true, force: true })
  console.log(`${name}@${version}`)
}

/** The parent's optional dependency for this OS and architecture, in place of the others for this OS. */
function swapOptional(parent) {
  const deps = json(nm(...parent.split('/'), 'package.json')).optionalDependencies ?? {}
  const want = Object.keys(deps).find((d) => d.endsWith(`-${platform}-${arch}`))
  if (!want) throw new Error(`${parent} has no package for ${platform}-${arch}`)
  for (const other of Object.keys(deps)) {
    if (other !== want && other.includes(`-${platform}-`) && existsSync(nm(...other.split('/')))) {
      rmSync(nm(...other.split('/')), { recursive: true, force: true })
      console.log(`removed ${other}`)
    }
  }
  install(want, deps[want])
}

swapOptional('@lydell/node-pty')
swapOptional('@parcel/watcher')

// dugite reads npm_config_arch to pick its Git build.
rmSync(nm('dugite', 'git'), { recursive: true, force: true })
execFileSync(process.execPath, [nm('dugite', 'script', 'download-git.js')], {
  cwd: nm('dugite'),
  env: { ...process.env, npm_config_arch: arch },
  stdio: 'inherit'
})
// The script exits once the archive is unpacked.
const git = nm('dugite', 'git', 'bin', 'git')
if (!existsSync(git)) throw new Error('dugite did not unpack Git')
const kind = execFileSync('file', ['-b', git], { encoding: 'utf8' }).trim()
console.log(`git: ${kind}`)
const expect = arch === 'x64' ? /x86[-_]64/ : /arm64|aarch64/
if (!expect.test(kind)) throw new Error(`Git is not built for ${arch}: ${kind}`)
