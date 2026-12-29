const SITE_NAME = import.meta.env.VITE_SITE_NAME || '口令树洞';
const ICP_BEIAN = import.meta.env.VITE_ICP_BEIAN || '';

export default function Footer() {
  return (
    <footer className="w-full py-4 px-4 bg-white/80 border-t border-gray-200">
      <div className="max-w-7xl mx-auto text-center text-sm text-gray-500">
        <p className="text-xs text-gray-500 mb-1">
          私密树洞口令（群聊号），非龙族个人同步口令；明文口令绝不离开浏览器。
        </p>
        <p>
          © {new Date().getFullYear()} {SITE_NAME} · kouling.loongclan.xyz ·{' '}
          <a
            href="https://github.com/allen2life/kouling"
            target="_blank"
            rel="noopener noreferrer"
            className="hover:text-gray-700"
          >
            GitHub
          </a>
        </p>
        {ICP_BEIAN && (
          <p className="mt-1">
            <a
              href="https://beian.miit.gov.cn/"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-gray-700"
            >
              {ICP_BEIAN}
            </a>
          </p>
        )}
      </div>
    </footer>
  );
}
