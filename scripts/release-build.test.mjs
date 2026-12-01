import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { releaseBuildArgs } from './release-build.mjs'

const config = JSON.parse(
  readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8')
)
const pubkey = config.plugins.updater.pubkey

test('正式版标签必须生成已签名的应用内更新包', () => {
  const release = { RELEASE_TAG: 'v0.1.9' }
  assert.throws(() => releaseBuildArgs(release), /正式版需要配置/)
  assert.throws(
    () => releaseBuildArgs({ ...release, TAURI_UPDATER_PUBLIC_KEY: pubkey }),
    /正式版需要配置/
  )

  const signing = {
    ...release,
    TAURI_UPDATER_PUBLIC_KEY: pubkey,
    TAURI_SIGNING_PRIVATE_KEY: 'test-private-key',
  }
  const args = releaseBuildArgs(signing)
  assert.deepEqual(JSON.parse(args[2]), {
    bundle: { createUpdaterArtifacts: true },
  })
  assert.deepEqual(releaseBuildArgs(signing, true), ['bundle', '--config', args[2]])
  assert.throws(
    () => releaseBuildArgs({ ...signing, TAURI_UPDATER_PUBLIC_KEY: 'another-key' }),
    /内置公钥/
  )
})

test('普通构建内置更新公钥且无需签名私钥', () => {
  assert.match(
    Buffer.from(pubkey, 'base64').toString('utf8'),
    /^untrusted comment: minisign public key:[^\r\n]*\r?\nRW[A-Za-z0-9+/]{54}/
  )
  assert.equal(config.bundle.createUpdaterArtifacts ?? false, false)
  assert.deepEqual(releaseBuildArgs({}), ['build', '--', '--locked'])
  assert.deepEqual(releaseBuildArgs({ RELEASE_TAG: 'v0.1.9-rc.1' }), [
    'build',
    '--',
    '--locked',
  ])
})
