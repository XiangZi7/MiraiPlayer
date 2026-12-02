# Uni Playlist 歌单交换

在「平台对接」选择「导入 Uni Playlist」，打开 TuneWeave v1 JSON 文件后可以保存为「我的歌单」中的本机副本，或按原始顺序追加到播放队列。歌单页和队列工具栏都可导出。普通列表导出时会提示跳过的曲目数量。导入文件有无法识别的条目时会显示该条目的序号，请移除对应条目后再导入。

支持网易云、酷我、QQ 音乐、咪咕和汽水的歌曲。汽水以 `soda:` 加 19 位曲目编号标识歌曲。文件上限 4 MiB 及 3,000 首，同一歌曲可按原顺序出现多次。酷狗在两边使用不同的曲目标识，B 站音频编号和本地文件也暂不可交换。MV、播客和直播电台使用各自的资源类型。

文件只保存平台曲目标识和必要的展示文字。播放时向对应平台查询当前权限，QQ 音乐按官方授权提供试听，汽水按官方当前授权提供整曲或试听。兼容的格式字段见 [TuneWeave Uni Playlist 文档](https://github.com/MOPELotus/TuneWeave/blob/v1.0.0-beta.4/docs/uni-playlist.md)。

```sh
node --test scripts/uni-playlist.test.mjs
node scripts/context-menu.browser.mjs --uni-only
```

第一条检查格式及数据取舍。第二条以 Chromium 和模拟平台响应检查导入、按位置播放、单项移出、撤销、导出及重载恢复。可通过 `MIRAI_TEST_BROWSER` 指定 Chromium 路径。
