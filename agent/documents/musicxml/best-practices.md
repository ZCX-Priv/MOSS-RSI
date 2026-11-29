# MusicXML 乐谱生成与预览

前端已支持 MusicXML：消息里的围栏闭合后渲染为可播放五线谱，侧边栏打开 `.musicxml` / `.xml` / `.mxl` 文件也可预览、播放与查看源码。

## 何时使用

- 用户要旋律、和弦、练习曲、钢琴谱、简谱之外的正式乐谱；
- 需要用户直接听到音高与节奏（播放）；
- 需要交付可被 MuseScore / Finale / Sibelius 继续编辑的乐谱文件。

只是描述音乐理论、音阶或和弦名称时，用普通 Markdown 即可，不必生成 MusicXML。

## 输出方式

- 消息内用 ` ```musicxml ` 围栏；也可以用 ` ```xml `，前端会按根元素自动识别。
- 根元素必须是 `<score-partwise>`（`score-timewise` 暂不支持排版与播放）。
- 一次写完整乐谱：`part-list`、`divisions`、拍号、小节时值必须齐全；不要中途截断，否则无法渲染。
- 落盘文件用 `.musicxml`；压缩谱用 `.mxl`（ZIP，内含 `META-INF/container.xml`）。

## 最小可用骨架

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="4.0">
  <work><work-title>小星星（片段）</work-title></work>
  <part-list>
    <score-part id="P1">
      <part-name>Piano</part-name>
    </score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>2</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>G</sign><line>2</line></clef>
      </attributes>
      <note>
        <pitch><step>C</step><octave>4</octave></pitch>
        <duration>2</duration>
        <type>quarter</type>
      </note>
      <note>
        <pitch><step>C</step><octave>4</octave></pitch>
        <duration>2</duration>
        <type>quarter</type>
      </note>
      <note>
        <pitch><step>G</step><octave>4</octave></pitch>
        <duration>2</duration>
        <type>quarter</type>
      </note>
      <note>
        <pitch><step>G</step><octave>4</octave></pitch>
        <duration>2</duration>
        <type>quarter</type>
      </note>
    </measure>
  </part>
</score-partwise>
```

## 结构约定

- `part-list/score-part@id` 必须与 `part@id` 一一对应。
- `divisions` 表示「每四分音符的时值单位」。上例 `divisions=2`：四分音符 `duration=2`，八分音符 `duration=1`，二分音符 `duration=4`。
- 每小节所有声部的 `duration` 总和必须等于拍号：`divisions × beats × (4 / beat-type)`。4/4 且 `divisions=2` 时为 8。
- 多声部用 `<backup>` / `<forward>` 回退与前进，不要用负 duration。
- 和弦用连续 `<note>`，从第二个音起加 `<chord/>`；和弦音不推进时值。
- 连音线用 `<tie type="start"/>` / `<tie type="stop"/>`，并在 `<notations><tied .../></notations>` 同步标注。
- 速度用 `<direction><direction-type><metronome>…</metronome></direction-type><sound tempo="100"/></direction>`；播放按 `sound tempo` 取值。
- 移调乐器在 `<attributes><transpose><chromatic>` 写半音数。
- 一个小节内不要重复声明 `divisions`；确需变更时放在该小节 `<attributes>` 内。

## 多乐器与音色

播放使用 GeneralUser GS 2.0.3（S. Christian Collins）与 SpessaSynth，支持 128 个 GM 音色和鼓。按 `part-name` 会做关键词推断，但**显式写 `midi-program` / `midi-channel` 最可靠**：

```xml
<score-part id="P1">
  <part-name>Piano</part-name>
  <midi-instrument id="P1-I1">
    <midi-channel>1</midi-channel>
    <midi-program>1</midi-program>
  </midi-instrument>
</score-part>
<score-part id="P2">
  <part-name>Violin</part-name>
  <midi-instrument id="P2-I1">
    <midi-channel>2</midi-channel>
    <midi-program>41</midi-program>
  </midi-instrument>
</score-part>
```

- `midi-program` 为 GM 编号 1-128：Piano=1、Acoustic Guitar=25、Violin=41、Flute=74。
- `midi-channel` 为 1-16；10 是鼓通道。
- 鼓用 `<midi-unpitched>`（1-128）映射到具体打击乐音色；没有映射的 `<unpitched>` 不发声。
- 超过 15 个旋律声部会复用 MIDI 通道，后设置的音色会覆盖前一个。
- 音色由应用内置，不支持曲中换音色。

## 播放支持范围

会播放：

- 音高（`step` / `alter` / `octave`）、时值、休止符；
- 和弦、连音线、多声部 `backup` / `forward`；
- `sound tempo` 与 `<metronome><per-minute>` 速度；
- `<transpose><chromatic>` 移调；
- `<velocity>` 与 `<dynamics>` 力度；
- `midi-program` / `midi-channel` 对应的 GM 音色；
- 鼓：有 `<midi-unpitched>` 映射的 `<unpitched>`；
- sustain 踏板（`<pedal type="start|change|stop"/>`，CC64）。

不会播放（可切换到源码查看）：

- `score-timewise`（暂不支持排版与播放，请改用 `score-partwise`）；
- 反复、跳转、D.C./D.S.、反复记号；
- 装饰音、倚音；
- 没有 `<midi-unpitched>` 映射的打击乐；
- 曲中换音色、渐强渐弱（只按当前力度记号）。

## 规模与性能

- 单次建议 ≤ 200 小节、≤ 2MB；超出时先分乐章/分段输出。
- 侧边栏文本读取上限为 8MB 字节；超过会被截断并只显示源码，无法成谱。
- 大型管弦乐谱排版较慢，OSMD 会自适应容器宽度；窄侧边栏内可横向滚动查看。

## 文件形态

- `.musicxml`：纯文本 MusicXML，直接预览/播放。
- `.xml`：内容根元素为 `score-partwise` 时自动识别为乐谱；`score-timewise` 会识别但暂不支持排版，其他 XML 仍按代码显示。
- `.mxl`：ZIP 压缩谱，前端读取 `META-INF/container.xml` 的 `rootfile`，源码视图展示解包后的 MusicXML。

## 常见错误

- 缺少 `part-list` 或 `part`：无法生成声部，谱面为空。
- `duration` 与拍号不匹配：小节线错位或排版异常。
- 有 `<chord/>` 但前面没有同起点的音：和弦音落点错误。
- 连音线只有 `<tie>` 没有 `<tied>`（或相反）：部分软件不识别延音。
- 使用 `score-timewise`：当前暂不支持排版与播放，改用 `score-partwise`。

## 验收清单

1. 消息围栏闭合后出现五线谱，而不是代码；
2. 播放/暂停/停止可用，时间、小节与乐谱指示器同步推进；
3. 拖动/点击进度条、点击谱面小节都能跳转；
4. 多乐器音色正确，鼓能发声；
5. 「预览 / 代码」可来回切换；
6. 侧边栏打开 `.musicxml` / `.mxl` 同样可预览、播放、看源码；
7. 普通 XML 不会被误判为乐谱。
