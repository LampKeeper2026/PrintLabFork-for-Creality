import {useEffect, useState} from 'react';
import {LockKeyhole} from 'lucide-react';
import {t as tr} from './i18n.js';

const repository = 'https://github.com/LampKeeper2026/PrintLab';
const upstreamRepository = 'https://github.com/AFangTeam/PrintLab';
const credits = [
  ['SolidCraft', 'Apache-2.0 / MIT'], ['Creality Print', 'AGPL-3.0'],
  ['Text-to-CAD', 'MIT'], ['Bambuddy', 'AGPL-3.0'], ['Bambu Studio'],
  ['React', 'MIT'], ['Three.js', 'MIT'], ['Lucide', 'ISC'],
].map(([name, license]) => ({name, license}));

export function useSettingsInfo(open) {
  const [info, setInfo] = useState({version:'1.1.0', edition:'Creality Hi & SolidCraft Edition'});
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    fetch('/api/about', {signal: controller.signal})
      .then(r => r.ok ? r.json() : null)
      .then(data => { if (data?.version) setInfo(data); })
      .catch(() => {}); // Keep the bundled notice available offline.
    return () => controller.abort();
  }, [open]);
  return info;
}

export function About({info, logo, onDocument}) {
  const repo = info.fork_repository_url || repository;
  const upstream = info.repository_url || upstreamRepository;
  const allCredits = [...(info.fork_integrations || []), ...(info.third_party || credits)];
  function read(name, url) {
    onDocument({name, path:name, url:url || '/api/documents/' + name});
  }
  return <div className="about-stack">
    <section className="info-card">
      <div className="about-title">{logo}<h2>PrintLab</h2><small>v{info.version}</small></div>
      {info.edition && <div><small>{info.edition}</small></div>}
      <p>{tr("阿方团队开源的本地 3D 打印工作台")}</p>
      <div className="info-actions">
        <a href={repo} target="_blank" rel="noreferrer">{tr("GitHub 仓库 ↗")}</a>
        <a href={upstream} target="_blank" rel="noreferrer">{tr("上游仓库 ↗")}</a>
        <a href={info.issues_url || repo + '/issues'} target="_blank" rel="noreferrer">{tr("反馈问题 ↗")}</a>
      </div>
    </section>
    <section className="info-card">
      <strong>{tr("版权与许可")}</strong>
      <div>{info.copyright || 'Copyright (c) 2026 AFangTeam / 阿方 (Eric)'}<br/>PrintLab — {upstream}</div>
      <div><small>{info.license_name || 'PolyForm Noncommercial License 1.0.0'}</small></div>
      <p>{tr("个人、学习、研究与非商业使用免费开源；商业用途或商用分发需另行授权。")}</p>
      <div className="info-actions">
        <button onClick={() => read('LICENSE.md', info.license_doc_url)}>{tr("查看 LICENSE.md")}</button>
        <button onClick={() => read('NOTICE.txt', info.notice_doc_url)}>{tr("查看 NOTICE.txt")}</button>
      </div>
    </section>
    <section className="info-card">
      <strong>{tr("第三方致谢")}</strong>
      <div className="about-credits">{allCredits.map(({name,license}) =>
        <span key={name}>{name}{license && <em> ({license})</em>}</span>)}</div>
      <p>{tr("独立工具遵循各自许可，列名不代表上游背书。")}</p>
    </section>
    <section className="info-card privacy"><LockKeyhole size={15}/>{tr("模型、项目与打印机凭据仅保存在本机工作空间，不上传云端。")}</section>
  </div>;
}

export function Connection({nativeUrl}) {
  const [status, setStatus] = useState(null);
  const [creality, setCreality] = useState(null);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setStatus(null);
    setCreality(null);
    fetch('/api/bambuddy/status', {signal:controller.signal})
      .then(r => r.ok ? r.json() : {})
      .then(setStatus)
      .catch(() => { if (!controller.signal.aborted) setStatus({}); });
    fetch('/api/creality/doctor', {signal:controller.signal})
      .then(r => r.ok ? r.json() : null)
      .then(setCreality)
      .catch(() => { if (!controller.signal.aborted) setCreality(null); });
    return () => controller.abort();
  }, [attempt]);
  const alternate = status?.alternate_found && status.alternate_url;
  const url = alternate || (status?.reachable && (status.active_url || status.configured_url));
  const fluidd = creality?.lan?.fluidd_url;
  return <>
    <section className="info-card connection" aria-live="polite">
      <strong>Creality Hi &amp; SolidCraft {creality?.creality_print?.found && <span className="connected">{tr("已就绪")}</span>}</strong>
      {!creality ? <p>{tr("正在检查本地工具…")}</p> : <>
        <p>{tr("Creality Print：{0} · SolidCraft CLI：{1}", creality.creality_print?.version_label || tr("未检测"), creality.solidcraft?.available ? tr("可用") : tr("未检测"))}</p>
        <p>{tr("已读取 Creality Hi 自定义耗材预设：{0} 种（260×260×300 mm · 0.4 mm）", creality.user_filament_count ?? 0)}</p>
      </>}
      <div className="info-actions">
        {fluidd && <a href={nativeUrl(fluidd, "/")} target="_blank" rel="noreferrer">Fluidd (4408) ↗</a>}
        <button disabled={!creality && !status} onClick={() => retry(n => n+1)}>{tr("重新检查")}</button>
      </div>
    </section>
    <section className="info-card connection" aria-live="polite">
      <strong>Bambuddy {url && !alternate && <span className="connected">{tr("已连接")}</span>}</strong>
      {!status ? <p>{tr("正在检查连接…")}</p> : alternate ? <>
        <b>{tr("配置端口无响应，检测到备用本机端口可达。")}</b>
        <p>{tr("确认地址后，将 Runtime/config.json 中的 bambuddy_url 改为下方地址，再重新检查。")}</p>
      </> : !url && <p>{tr("请启动 Bambuddy 服务，核对 Runtime/config.json 中 bambuddy_url 的端口，再重新检查。")}</p>}
      <div className="info-actions">
        {url && <a href={nativeUrl(url, "/")} target="_blank" rel="noreferrer">{url} ↗</a>}
        <button disabled={!status} onClick={() => retry(n => n+1)}>{tr("重新检查")}</button>
      </div>
    </section>
  </>;
}
