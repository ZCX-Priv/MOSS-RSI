// UI/WebUI/src/render/music/mxl.ts
// .mxl（压缩 MusicXML）解包：从 ZIP 中定位主谱 XML。
//
// 规范：META-INF/container.xml 的 <rootfile full-path="..."> 指向主谱；
// 缺失时回退为第一个 .musicxml/.xml 条目（排除 META-INF 与隐藏文件）。
// jszip 动态加载：只有真正打开 .mxl 时才拉取该 chunk。

/** 压缩包内主谱缺失或读取失败时抛错 */
export async function extractMusicXmlFromMxl(buffer: ArrayBuffer): Promise<string> {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(buffer);
  const names = Object.keys(zip.files);

  const containerName = names.find((name) => name.toLowerCase() === 'meta-inf/container.xml');
  if (containerName) {
    const containerFile = zip.file(containerName);
    if (containerFile) {
      const containerXml = await containerFile.async('string');
      const doc = new DOMParser().parseFromString(containerXml, 'application/xml');
      const rootfile = doc.querySelector('rootfile');
      const fullPath = rootfile?.getAttribute('full-path')?.trim();
      if (fullPath) {
        const entry = zip.file(fullPath);
        if (entry) return await entry.async('string');
      }
    }
  }

  // 回退：按名称排序取第一个非 META-INF 的谱面 XML
  const candidate = names
    .filter((name) => {
      const lower = name.toLowerCase();
      if (lower.startsWith('meta-inf/')) return false;
      if (lower.split('/').some((part) => part.startsWith('.'))) return false;
      return lower.endsWith('.musicxml') || lower.endsWith('.xml');
    })
    .sort()[0];
  if (candidate) {
    const entry = zip.file(candidate);
    if (entry) return await entry.async('string');
  }

  throw new Error('No MusicXML score found in MXL archive');
}
