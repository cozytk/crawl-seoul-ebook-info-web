// Run the same two runtimes locally that Vercel serves in production.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const port = process.env.PORT || '3199';
const python = spawn(process.env.PYTHON || 'python3', ['api/ratings.py'], { stdio: ['ignore', 'pipe', 'inherit'] });
let next;
const stop = () => { next?.kill(); python.kill(); };
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
python.once('exit', code => {
  if (!next) console.error('평점 서비스를 시작하려면 python3 -m pip install -r requirements.txt 를 실행하세요.');
  next?.kill();
  process.exitCode = code || 0;
});
const [message] = await once(python.stdout, 'data').catch(() => []);
if (message) {
  const ratingsPort = Number(String(message).trim());
  if (!Number.isInteger(ratingsPort)) throw new Error('평점 서비스 포트를 열지 못했습니다.');
  next = spawn(process.execPath, [require.resolve('next/dist/bin/next'), 'dev', '-p', port], {
    env: { ...process.env, LOCAL_RATINGS_PORT: String(ratingsPort) }, stdio: 'inherit'
  });
  next.once('exit', () => python.kill());
}
