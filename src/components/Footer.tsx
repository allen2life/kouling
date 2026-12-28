import React from 'react';

const SITE_NAME = process.env.REACT_APP_SITE_NAME || '口令树洞';
const ICP_BEIAN = process.env.REACT_APP_ICP_BEIAN || '';

const Footer: React.FC = () => {
    return (
        <footer className="w-full py-4 px-4 bg-white/80 border-t">
            <div className="max-w-7xl mx-auto text-center text-sm text-gray-500">
                <p>
                    © {new Date().getFullYear()} {SITE_NAME} ·{' '}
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
};

export default Footer;
