import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./photo-pose.py', import.meta.url));

// 只在校验过的主照请求中运行。照片通过标准输入发送，不写临时文件、不继承服务密钥。
export function measurePoses(images) {
  const python = process.env.CHUJIAN_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const env = { PATH: process.env.PATH, ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}) };
  return new Promise((resolve, reject) => {
    const child = execFile(python, ['-I', '-B', '-X', 'utf8', script],
      { windowsHide: true, env, timeout: 5000, maxBuffer: 16384 }, (error, output) => {
        if (error) return reject(error);
        try { resolve(JSON.parse(output)); } catch (err) { reject(err); }
      });
    child.stdin.on('error', reject);
    for (const image of images) child.stdin.write(image.slice(image.indexOf(',') + 1) + '\n');
    child.stdin.end();
  });
}

function usable(p) {
  return p && [p.yaw, p.roll, p.pitch].every(Number.isFinite)
    && Math.abs(p.yaw) <= .85 && Math.abs(p.roll) <= 48 && p.pitch >= .2 && p.pitch <= .9;
}

// 转向优先，俯仰易受五官比例和表情影响，只做辅助。
function distance(a, b) {
  return Math.hypot((a.yaw - b.yaw) / .18, (a.roll - b.roll) / 15, (a.pitch - b.pitch) / .25);
}

function cues(target, source) {
  const hints = [];
  if (Math.abs(target.yaw - source.yaw) >= .18) {
    if (Math.abs(target.yaw) <= .08) hints.push(['face nearly forward', '脸接近正面']);
    else if (target.yaw >= .16) hints.push(['nose points toward frame-right', '鼻尖朝画面右侧']);
    else if (target.yaw <= -.16) hints.push(['nose points toward frame-left', '鼻尖朝画面左侧']);
  }
  if (Math.abs(target.roll - source.roll) >= 10) {
    if (Math.abs(target.roll) <= 6) hints.push(['eye line nearly level', '双眼连线接近水平']);
    else if (target.roll >= 10) hints.push(['eye line slopes down toward frame-right', '双眼连线向画面右侧下倾']);
    else if (target.roll <= -10) hints.push(['eye line slopes down toward frame-left', '双眼连线向画面左侧下倾']);
  }
  if (!hints.length) return {};
  return {
    english: `\nMatch IMAGE 1 as seen by the viewer: ${hints.map(h => h[0]).join(', ')}. Ignore the selfie angle.`,
    chinese: `按观者看到的底图方向，${hints.map(h => h[1]).join('，')}，不要沿用自拍角度。`,
  };
}

function closest(target, sources) {
  if (!usable(target) || !usable(sources[0])) return -1;
  let best = 0;
  for (let i = 1; i < sources.length; i++) {
    if (usable(sources[i]) && distance(target, sources[i]) < distance(target, sources[best])) best = i;
  }
  return distance(target, sources[0]) - distance(target, sources[best]) < .35 ? 0 : best;
}

// 左右均以照片画面为准。转向和俯仰是五点相对位置，不能当作度数。
export function poseFit(target, sources) {
  const index = closest(target, sources);
  if (index < 0) return null;
  const source = sources[index];
  const yaw = Math.abs(target.yaw - source.yaw);
  const roll = Math.abs(target.roll - source.roll);
  const pitch = Math.abs(target.pitch - source.pitch);
  let advice = '';
  if (roll >= 16 && roll / 16 >= yaw / .30) {
    advice = Math.abs(target.roll) < 8 ? '把头摆正，让双眼尽量水平。'
      : target.roll > 0 ? '头向画面右侧轻轻倾斜。' : '头向画面左侧轻轻倾斜。';
  } else if (yaw >= .30) {
    advice = Math.abs(target.yaw) < .13 ? '正对镜头，露出两侧脸颊。'
      : target.yaw > 0 ? '脸转向画面右侧，露出双眼。' : '脸转向画面左侧，露出双眼。';
  } else if (pitch >= .20) {
    advice = '照着模板调整下巴的高低，保持五官清晰。';
  }
  return { index, advice, score: distance(target, source) };
}

let checking = 0;
export async function checkPoses(work) {
  // 检查只提供建议，限制同时运行的本地进程数，给正式任务留出余量。
  if (checking >= 2) return { unavailable: true };
  checking++;
  try { return await work(); }
  catch { return { unavailable: true }; }
  finally { checking--; }
}

export async function matchPose(base, references, measure = measurePoses) {
  let poses;
  try { poses = await measure([base, ...references]); }
  catch { return { references }; }
  if (!Array.isArray(poses) || poses.length !== references.length + 1) return { references };
  const [target, ...sources] = poses;
  const best = closest(target, sources);
  if (best < 0) return { references };
  const ordered = best ? [references[best], ...references.filter((_, i) => i !== best)] : references;
  return { references: ordered, ...cues(target, poses[best + 1]) };
}
