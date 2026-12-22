import assert from 'node:assert/strict'
import test from 'node:test'
import { publicAvatar } from '../src/services/public-avatar.ts'

// 覆盖平台原始地址和旧版已编码的尺寸模板，确保反复读写后地址稳定。
test('酷狗公开头像升级 HTTPS 并补齐尺寸模板', () => {
  const expected = 'https://imge.kugou.com/kugouicon/165/user.jpg'
  for (const source of [
    'http://imge.kugou.com/kugouicon/{size}/user.jpg',
    'https://imge.kugou.com/kugouicon/%7Bsize%7D/user.jpg',
    'http://imge.kugou.com/kugouicon/%7bsize%7d/user.jpg',
    expected,
  ]) {
    assert.equal(publicAvatar(source), expected)
  }
  assert.equal(
    publicAvatar('http://img.kugou.com/avatar.jpg'),
    'https://img.kugou.com/avatar.jpg'
  )
})

// 已选尺寸、文件名和查询参数可能参与 CDN 校验，不能随占位符一起改写。
test('酷狗头像保留现有尺寸与查询参数', () => {
  const source = 'https://imge.kugou.com/kugouicon/100/u-%7Bsize%7D.jpg'
  const query = '?size=%7Bsize%7D&v=1%2B2'
  assert.equal(publicAvatar(source + query), source + query)
  assert.equal(
    publicAvatar('http://img.kugou.com/avatar/{size}/a.png' + query),
    'https://img.kugou.com/avatar/165/a.png' + query
  )
})

// 其他平台的 HTTPS 地址不套用酷狗规则，网易云继续支持原来的图片域名。
test('网易云头像升级与其他 HTTPS 来源保持兼容', () => {
  assert.equal(
    publicAvatar('http://p12.music.126.net/photo.png'),
    'https://p12.music.126.net/photo.png'
  )
  const other = 'https://example.org/avatar/%7Bsize%7D/a.png'
  assert.equal(publicAvatar(other), other)
})

// 只根据实际主机判断 HTTP 升级资格，拒绝凭据、仿冒域名和非默认端口。
test('不接受不可信 HTTP 头像、含凭据的链接及非法输入', () => {
  for (const source of [
    null,
    17,
    '',
    'not a URL',
    'data:image/png;base64,AAAA',
    'https://img.kugou.com/' + 'x'.repeat(2048),
    'https://user:password@imge.kugou.com/user.jpg',
    'http://user@img.kugou.com/avatar.png',
    'http://imge.kugou.com:8080/avatar.png',
    'http://imge.kugou.com.example.org/avatar.png',
    'http://fakeimg.kugou.com/avatar.png',
    'http://p1.music.126.net.example.org/avatar.png',
    'http://example.org/imge.kugou.com/avatar.png',
  ]) {
    assert.equal(publicAvatar(source), null)
  }
})
