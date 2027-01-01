import {useEffect, useState} from 'react';
import {ExternalLink, LockKeyhole, RefreshCw, Wifi} from 'lucide-react';
import {t as tr} from './i18n.js';
import {post} from './StudioViews.jsx';

const repository = 'https://github.com/LampKeeper2026/PrintLabFork-for-Creality';
const upstreamRepository = 'https://github.com/AFangTeam/PrintLab';
const credits = [
  ['SolidCraft', 'Apache-2.0 / MIT'], ['Creality Print', 'AGPL-3.0'],
  ['Text-to-CAD', 'MIT'], ['Bambuddy', 'AGPL-3.0'], ['Bambu Studio'],
  ['React', 'MIT'], ['Three.js', 'MIT'], ['Lucide', 'ISC'],
].map(([name, license]) => ({name, license}));

export function useSettingsInfo(open) {
  const [info, setInfo] = useState({version:'1.2.3', edition:'Creality & SolidCraft Edition'});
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
  const [upd, setUpd] = useState(null);
  const [updBusy, setUpdBusy] = useState(false);
  const [updMsg, setUpdMsg] = useState('');
  const [updErr, setUpdErr] = useState('');
  function read(name, url) {
    onDocument({name, path:name, url:url || '/api/documents/' + name});
  }
  async function checkUpdate() {
    setUpdBusy(true); setUpdErr(''); setUpdMsg('');
    try {
      const r = await fetch('/api/update/check', {cache: 'no-store'});
      const data = await r.json();
      setUpd(data);
      if (!data.ok) setUpdErr(tr("更新检查失败：{0}", data.error || 'HTTP'));
      else if (data.update_available) setUpdMsg(tr("发现新版本 v{0}", data.latest_version));
      else setUpdMsg(tr("已是最新版本（v{0}）", data.current_version || info.version));
    } catch (e) {
      setUpdErr(tr("更新检查失败：{0}", e.message));
    } finally { setUpdBusy(false); }
  }
  async function runUpdate() {
    setUpdBusy(true); setUpdErr(''); setUpdMsg(tr("正在下载并校验 SHA-256…"));
    try {
      await post('/api/update/install', {});
      setUpdMsg(tr("已启动安装程序，请按提示完成更新。"));
    } catch (e) {
      setUpdErr(e.message || tr("更新检查失败：{0}", 'install'));
    } finally { setUpdBusy(false); }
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
        <button type="button" disabled={updBusy} onClick={checkUpdate}>
          <RefreshCw size={13}/> {updBusy && !upd?.update_available ? tr("正在检查更新…") : tr("检查更新")}
        </button>
        {upd?.update_available && (
          <button type="button" className="creality-detect-pill" disabled={updBusy} onClick={runUpdate}>
            {tr("立即下载并更新")}
          </button>
        )}
      </div>
      {updMsg && <p className="creality-feedback" role="status">{updMsg}</p>}
      {updErr && <p className="inline-error" role="alert">{updErr}</p>}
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
  const [antigravity, setAntigravity] = useState(null);
  const [attempt, retry] = useState(0);
  const [hostInput, setHostInput] = useState('');
  const [hostTouched, setHostTouched] = useState(false);
  const [modelInput, setModelInput] = useState('Creality Hi');
  const [saving, setSaving] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [scLaunching, setScLaunching] = useState(false);
  const [agyLaunching, setAgyLaunching] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setStatus(null);
    setCreality(null);
    setAntigravity(null);
    fetch('/api/bambuddy/status', {signal:controller.signal})
      .then(r => r.ok ? r.json() : {})
      .then(setStatus)
      .catch(() => { if (!controller.signal.aborted) setStatus({}); });
    fetch('/api/creality/doctor', {signal:controller.signal})
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (!controller.signal.aborted) {
          setCreality(data);
          if (!hostTouched && data) {
            setHostInput(data.configured_host || data.detected_devices?.[0]?.ip || '');
          }
          if (data?.selected_model) setModelInput(data.selected_model);
        }
      })
      .catch(() => { if (!controller.signal.aborted) setCreality(null); });
    fetch('/api/antigravity/status', {signal:controller.signal})
      .then(r => r.ok ? r.json() : {available: false})
      .then(data => { if (!controller.signal.aborted) setAntigravity(data || {available: false}); })
      .catch(() => { if (!controller.signal.aborted) setAntigravity({available: false}); });
    return () => controller.abort();
  }, [attempt]);

  async function launchCrealityPrint() {
    setLaunching(true);
    setError('');
    setFeedback('');
    try {
      const res = await post('/api/creality/open', {launch_only: true});
      setFeedback(tr("已启动 {0}（不会自动打印）", res.version_label || 'Creality Print'));
    } catch (e) {
      setError(e.message || tr("请求失败 ({0})", 'open'));
    } finally {
      setLaunching(false);
    }
  }

  async function launchSolidCraft() {
    setScLaunching(true);
    setError('');
    setFeedback('');
    try {
      await post('/api/solidcraft/open', {launch_only: true, enable_control: true});
      setFeedback(tr("已启动 SolidCraft（MCP 27878 就绪）"));
    } catch (e) {
      setError(e.message || tr("请求失败 ({0})", 'solidcraft'));
    } finally {
      setScLaunching(false);
    }
  }

  async function launchAntigravity() {
    setAgyLaunching(true);
    setError('');
    setFeedback('');
    try {
      await post('/api/antigravity/open', {});
      setFeedback(tr("已启动 Antigravity CLI"));
    } catch (e) {
      setError(e.message || tr("请求失败 ({0})", 'antigravity'));
    } finally {
      setAgyLaunching(false);
    }
  }

  async function saveLanHost(overrideHost, overrideModel) {
    const target = typeof overrideHost === 'string' ? overrideHost : hostInput;
    const model = typeof overrideModel === 'string' ? overrideModel : modelInput;
    setSaving(true);
    setError('');
    setFeedback('');
    try {
      const updated = await post('/api/creality/config', {host: target.trim(), model});
      setCreality(updated);
      setHostInput(updated.configured_host || '');
      if (updated.selected_model) setModelInput(updated.selected_model);
      setHostTouched(false);
      setFeedback(tr("已保存 Creality Hi 连接设置。"));
      window.dispatchEvent(new Event('printlab:refresh'));
    } catch (e) {
      setError(e.message || tr("请求失败 ({0})", 'config'));
    } finally {
      setSaving(false);
    }
  }

  const alternate = status?.alternate_found && status.alternate_url;
  const url = alternate || (status?.reachable && (status.active_url || status.configured_url));
  const fluidd = creality?.lan?.fluidd_url;
  const lanOnline = creality?.lan?.state === 'online';
  const isCrealityBackend = creality?.printer_backend === 'creality_hi';
  const detected = creality?.detected_devices || [];
  const models = creality?.creality_models || [];

  return <>
    <section className="info-card connection" aria-live="polite">
      <strong>
        Creality Print &amp; Creality Printers{' '}
        {creality?.creality_print?.found && <span className="connected">{lanOnline ? tr("已连接") : tr("已就绪")}</span>}
      </strong>
      {!creality ? <p>{tr("正在检查本地工具…")}</p> : <>
        <p>{tr("Creality Print：{0} · SolidCraft CLI：{1}", creality.creality_print?.version_label || tr("未检测"), creality.solidcraft?.available ? tr("可用") : tr("未检测"))}</p>
        <p>{tr("已支持 {0} 款 Creality 机型", creality.creality_model_count ?? models.length)} · {tr("已读取 Creality Hi 自定义耗材预设：{0} 种（260×260×300 mm · 0.4 mm）", creality.user_filament_count ?? 0)}</p>
        <div className="creality-lan-box">
          <div className="creality-lan-status">
            <Wifi size={14}/>
            <span>
              {lanOnline
                ? tr("LAN 在线 · {0}", creality.configured_host || creality.lan?.host || '')
                : creality.configured_host
                  ? tr("LAN 离线（Creality Print 本地连接仍可用）")
                  : tr("未配置 LAN IP（当前为 Creality Print 本地手动交接模式）")}
            </span>
          </div>
          <form className="creality-lan-form" onSubmit={e => { e.preventDefault(); saveLanHost(); }}>
            {models.length > 0 && (
              <select
                aria-label={tr("Creality 机型")}
                value={modelInput}
                onChange={e => setModelInput(e.target.value)}
                style={{padding:'7px 10px',borderRadius:'8px',border:'1px solid var(--line)',background:'var(--panel-solid,var(--panel))',color:'var(--text)',fontSize:'13px'}}
              >
                {models.map(m => (
                  <option key={m.model} value={m.model}>
                    {m.model} ({Math.round(m.width_mm)}×{Math.round(m.depth_mm)}×{Math.round(m.height_mm)})
                  </option>
                ))}
              </select>
            )}
            <input
              type="text"
              aria-label={tr("Creality Hi IP 地址")}
              placeholder={tr("例如 192.168.1.100（留空则仅本地手动交接）")}
              value={hostInput}
              onChange={e => { setHostTouched(true); setHostInput(e.target.value); }}
            />
            <button type="submit" disabled={saving}>
              {saving ? tr("正在测试连接…") : tr("保存并测试连接")}
            </button>
          </form>
          {detected.length > 0 && (
            <div className="creality-detect-row">
              <span>{tr("已从 Creality Print 自动检测：")}</span>
              {detected.map(dev => (
                <button
                  key={dev.ip}
                  type="button"
                  className="creality-detect-pill"
                  disabled={saving}
                  onClick={() => { setHostInput(dev.ip); saveLanHost(dev.ip); }}
                >
                  {dev.model} ({dev.ip}) · {tr("使用此 IP")}
                </button>
              ))}
            </div>
          )}
        </div>
      </>}
      {feedback && <p className="creality-feedback" role="status">{feedback}</p>}
      {error && <p className="inline-error" role="alert">{error}</p>}
      <div className="info-actions">
        {creality?.creality_print?.found && (
          <button type="button" disabled={launching} onClick={launchCrealityPrint}>
            <ExternalLink size={14}/> {launching ? tr("正在打开 Creality Print…") : tr("启动 Creality Print")}
          </button>
        )}
        {fluidd && (
          <a href={fluidd} target="_blank" rel="noreferrer">Fluidd (4408) ↗</a>
        )}
        <button type="button" disabled={!creality && !status} onClick={() => retry(n => n + 1)}>
          <RefreshCw size={13}/> {tr("重新检查")}
        </button>
      </div>
    </section>

    <section className="info-card connection" aria-live="polite">
      <strong>
        SolidCraft CAD{' '}
        {creality?.solidcraft?.available && (
          <span className="connected">{creality.solidcraft?.live_control?.listening ? tr("已连接") : tr("已就绪")}</span>
        )}
      </strong>
      {!creality ? <p>{tr("正在检查本地工具…")}</p> : (
        <>
          <p>
            {creality.solidcraft?.version || (creality.solidcraft?.available ? 'solidcraft-cli' : tr("未检测"))} ·{' '}
            {creality.solidcraft?.live_control?.listening
              ? tr("SolidCraft 实时连接：运行中（ポート {0}）", creality.solidcraft.live_control.port)
              : tr("SolidCraft 实时连接：未启动（ポート {0}）", creality.solidcraft?.live_control?.port ?? 27878)}
          </p>
          <div className="info-actions">
            {creality.solidcraft?.app_available ? (
              <button type="button" disabled={scLaunching} onClick={launchSolidCraft}>
                <ExternalLink size={14}/> {scLaunching ? tr("正在启动 SolidCraft…") : tr("启动 SolidCraft")}
              </button>
            ) : (
              <a href="https://github.com/tangency-labs/solidcraft" target="_blank" rel="noreferrer">
                {tr("下载 SolidCraft ↗")}
              </a>
            )}
            <button type="button" onClick={() => retry(n => n + 1)}>
              <RefreshCw size={13}/> {tr("重新检查")}
            </button>
          </div>
        </>
      )}
    </section>

    <section className="info-card connection" aria-live="polite">
      <strong>
        Antigravity CLI (agy){' '}
        {antigravity && (antigravity.available
          ? <span className="connected">{tr("已就绪")}</span>
          : <small style={{color:'var(--muted)',background:'var(--line)'}}>{tr("未检测")}</small>)}
      </strong>
      {!antigravity ? <p>{tr("正在检查本地工具…")}</p> : (
        <>
          <p>
            {antigravity.available
              ? `${antigravity.version || 'agy'} · ${tr("Antigravity CLI 交互式会话（支持 --add-dir 工作空间）")}`
              : tr("未检测到 agy CLI，请先安装 Antigravity CLI")}
          </p>
          <div className="info-actions">
            {antigravity.available ? (
              <button type="button" disabled={agyLaunching} onClick={launchAntigravity}>
                <ExternalLink size={14}/> {agyLaunching ? tr("正在启动 Antigravity CLI…") : tr("启动 Antigravity CLI")}
              </button>
            ) : (
              <a href={antigravity.docs_url || 'https://antigravity.google'} target="_blank" rel="noreferrer">
                {tr("安装 Antigravity CLI ↗")}
              </a>
            )}
            <button type="button" onClick={() => retry(n => n + 1)}>
              <RefreshCw size={13}/> {tr("重新检查")}
            </button>
          </div>
        </>
      )}
    </section>

    {isCrealityBackend ? (
      <details className="info-card connection creality-optional-card">
        <summary>
          <strong>Bambuddy</strong>{' '}
          <small>{tr("可选备用后端（当前使用 Creality Hi）")}</small>
        </summary>
        {!status ? <p>{tr("正在检查连接…")}</p> : alternate ? <>
          <b>{tr("配置端口无响应，检测到备用本机端口可达。")}</b>
          <p>{tr("确认地址后，将 Runtime/config.json 中的 bambuddy_url 改为下方地址，再重新检查。")}</p>
        </> : !url && <p>{tr("请启动 Bambuddy 服务，核对 Runtime/config.json 中 bambuddy_url 的端口，再重新检查。")}</p>}
        <div className="info-actions">
          {url && <a href={nativeUrl(url, "/")} target="_blank" rel="noreferrer">{url} ↗</a>}
          <button type="button" disabled={!status} onClick={() => retry(n => n + 1)}>{tr("重新检查")}</button>
        </div>
      </details>
    ) : (
      <section className="info-card connection" aria-live="polite">
        <strong>Bambuddy {url && !alternate && <span className="connected">{tr("已连接")}</span>}</strong>
        {!status ? <p>{tr("正在检查连接…")}</p> : alternate ? <>
          <b>{tr("配置端口无响应，检测到备用本机端口可达。")}</b>
          <p>{tr("确认地址后，将 Runtime/config.json 中的 bambuddy_url 改为下方地址，再重新检查。")}</p>
        </> : !url && <p>{tr("请启动 Bambuddy 服务，核对 Runtime/config.json 中 bambuddy_url 的端口，再重新检查。")}</p>}
        <div className="info-actions">
          {url && <a href={nativeUrl(url, "/")} target="_blank" rel="noreferrer">{url} ↗</a>}
          <button type="button" disabled={!status} onClick={() => retry(n => n + 1)}>{tr("重新检查")}</button>
        </div>
      </section>
    )}
  </>;
}
