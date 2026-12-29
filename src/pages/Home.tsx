import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { enterHole } from '../api';
import { isValidPwd, randomPwd, splitPwd } from '../pwd';
import { savePwdForHole } from '../identity';
import PasswordBoxes from '../components/PasswordBoxes';
import Footer from '../components/Footer';

export default function Home() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [parts, setParts] = useState<[string, string, string]>(['', '', '']);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [highlight, setHighlight] = useState(false);
  const autoEnteredRef = useRef(false);

  const doEnter = useCallback(
    async (pwd: string) => {
      if (pwd === '..') return;
      if (!isValidPwd(pwd)) {
        setError('口令格式不正确');
        return;
      }
      setBusy(true);
      setError('');
      try {
        const res = await enterHole(pwd);
        savePwdForHole(res.holeId, pwd);
        navigate(`/hole/${encodeURIComponent(res.holeId)}`);
      } catch (err) {
        setError((err as Error)?.message || '信息树没有响应！');
      } finally {
        setBusy(false);
      }
    },
    [navigate],
  );

  // 支持 /?pwd=abc.def.123 扫码一键直达
  useEffect(() => {
    const qp = searchParams.get('pwd');
    if (qp && !autoEnteredRef.current) {
      autoEnteredRef.current = true;
      setParts(splitPwd(qp));
      setSearchParams({}, { replace: true });
      void doEnter(qp);
    }
  }, [searchParams, setSearchParams, doEnter]);

  const pwd = parts.join('.');
  const hasAnyPart = Boolean(parts[0] || parts[1] || parts[2]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void doEnter(pwd);
  };

  const handleRandom = () => {
    const rp = randomPwd();
    setParts(splitPwd(rp));
    setError('');
    setHighlight(true);
    window.setTimeout(() => setHighlight(false), 900);
  };

  return (
    <div className="min-h-screen bg-gray-100 flex flex-col">
      {/* 经典顶部导航栏 */}
      <header className="w-full bg-white/90 backdrop-blur-sm border-b border-gray-200">
        <div className="max-w-7xl mx-auto px-4 py-3.5 flex justify-between items-center">
          <div className="flex items-center space-x-2.5">
            <img src="/logo.png" alt="口令树洞" className="h-8 w-8" />
            <span className="text-base font-bold text-primary leading-tight">
              口令树洞
              <br />
              <span className="text-xs font-semibold">kouling.xyz</span>
            </span>
          </div>
          <div className="text-sm sm:text-base text-gray-700">一个口令，传送信息</div>
        </div>
      </header>

      {/* 经典宇宙信息树主卡片 */}
      <main className="flex-1 flex items-center justify-center p-2 sm:p-4 bg-white/90">
        <div
          className="relative bg-cover bg-center rounded-lg shadow-xl w-full max-w-[900px] min-h-[540px] sm:h-[660px] overflow-hidden"
          style={{ backgroundImage: 'url(/background.jpg)' }}
        >
          {/* 右上角逐行诗句 */}
          <div
            className="absolute text-white text-sm sm:text-lg leading-relaxed pointer-events-none select-none"
            style={{
              textShadow: '2px 2px 4px rgba(0, 0, 0, 0.95)',
              top: '5%',
              right: '1rem',
              textAlign: 'right',
            }}
          >
            <div className="line-container">
              <p className="line">传说在宇宙中心，</p>
              <p className="line">有一株神奇的信息树，</p>
              <p className="line">它无限小，像一个点；</p>
              <p className="line">它又无限大，充斥整个宇宙。</p>
              <p className="line">树上有近乎无限的树洞，</p>
              <p className="line">每个树洞都有一个唯一的口令。</p>
              <p className="line">任何时间，任何地点、任何人，</p>
              <p className="line">通过引力波发送正确的口令，</p>
              <p className="line">就可以进入相应的树洞，</p>
              <p className="line">查阅和传送任何形式的信息。</p>
            </div>
          </div>

          {/* 右下角毛玻璃口令输入区 */}
          <div className="absolute bottom-4 sm:bottom-[46px] left-3 right-3 sm:left-auto sm:right-4 flex justify-center sm:justify-end">
            <div className="bg-white/90 backdrop-blur-sm p-4 rounded-lg shadow-lg w-full max-w-[332px]">
              <form onSubmit={handleSubmit} className="space-y-3.5">
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <label htmlFor="inputX" className="text-sm font-medium text-gray-700 flex items-center gap-1">
                      <span className="text-2xl leading-none" aria-hidden="true">
                        🔑
                      </span>
                      <span>请输入口令：</span>
                    </label>
                    <button
                      type="button"
                      onClick={handleRandom}
                      title="随机生成一组三段口令"
                      className="text-xs px-2 py-1 rounded bg-gray-100/90 hover:bg-gray-200 text-gray-600 hover:text-gray-800 transition-colors"
                    >
                      🎲 随机
                    </button>
                  </div>

                  <PasswordBoxes
                    variant="classic"
                    values={parts}
                    onChange={(v) => {
                      setParts(v);
                      setHighlight(false);
                      setError('');
                    }}
                    onSubmit={() => void doEnter(parts.join('.'))}
                    highlight={highlight}
                    autoFocus
                  />

                  <p className="text-center text-xxs text-gray-500 mt-1.5">
                    X,Y,Z分别由0~6个英文、数字、下划线或中文字符组成
                  </p>
                  {error && (
                    <p className="text-red-500 text-xs mt-1 text-center" role="alert">
                      {error}
                    </p>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={busy}
                  className="w-full py-1.5 px-3 bg-primary text-white rounded hover:bg-opacity-90 disabled:opacity-60 transition-colors"
                >
                  <span className="flex items-center justify-center gap-1.5">
                    <SignalIcon />
                    <span>{busy ? '发送中...' : '发送'}</span>
                    {hasAnyPart && (
                      <span className="text-gray-100 text-xs px-2 font-mono truncate max-w-[160px]">{pwd}</span>
                    )}
                  </span>
                </button>
              </form>
            </div>
          </div>
        </div>
      </main>

      <Footer />
    </div>
  );
}

function SignalIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="w-6 h-6 shrink-0"
      aria-hidden="true"
    >
      <path d="M9.348 14.652a3.75 3.75 0 0 1 0-5.304m5.304 0a3.75 3.75 0 0 1 0 5.304m-7.425 2.121a6.75 6.75 0 0 1 0-9.546m9.546 0a6.75 6.75 0 0 1 0 9.546M5.106 18.894c-3.808-3.807-3.808-9.98 0-13.788m13.788 0c3.808 3.807 3.808 9.98 0 13.788M12 12h.008v.008H12V12Zm.375 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Z" />
    </svg>
  );
}
