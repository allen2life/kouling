import React, { useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { createHole } from '../services/api';
import Footer from '../components/Footer'

const Create: React.FC = () => {
  const [name, setName] = useState('');
  const [pwd, setpwd] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const navigate = useNavigate();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请输入树洞名称');
      return;
    }

    try {
      setLoading(true);
      const response = await createHole(name, pwd);
      navigate(`/hole/${response.hole_id}`);
    } catch (err) {
      setError('创建失败，请重试');
    } finally {
      setLoading(false);
    }
  };

  const generateRandompwd = () => {
    const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    const length = Math.floor(Math.random() * 8) + 3; // 3-10位随机长度
    let result = '';
    for (let i = 0; i < length; i++) {
      result += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    setpwd(result);
  };

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col">
      {/* 头部 */}
      <header className="w-full bg-white shadow-sm">
        <div className="max-w-7xl mx-auto px-4 py-6 flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <Link to="/">
              <div className="flex items-center space-x-2">
                <img src="/favicon.svg" alt="口令树洞" className="h-8 w-8" />
                <span className="text-xl font-bold text-primary">口令树洞</span>
              </div>
            </Link>
          </div>
          <div className="text-gray-600">
            安全、简单的临时信息分享平台
          </div>
        </div>
      </header>

      {/* 主要内容 */}
      <div className="flex-1 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white rounded-lg shadow-lg p-8">
          <div className="text-center mb-8">
            <h1 className="text-2xl font-bold text-gray-900">创建口令树洞</h1>
            <p className="mt-2 text-gray-600">创建一个新的临时信息交换空间</p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-6">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                树洞名称
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary"
                placeholder="为你的树洞起个名字"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                访问口令
              </label>
              <div className="flex space-x-2">
                <input
                  type="text"
                  value={pwd}
                  onChange={(e) => setpwd(e.target.value)}
                  className="flex-1 px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary"
                  placeholder="可选，不填则自动生成"
                />
                <button
                  type="button"
                  onClick={generateRandompwd}
                  className="px-4 py-2 bg-gray-100 text-gray-600 rounded-lg hover:bg-gray-200"
                >
                  随机
                </button>
              </div>
            </div>

            {error && <p className="text-red-500 text-sm">{error}</p>}

            <button
              type="submit"
              disabled={loading}
              className={`w-full py-3 rounded-lg text-white font-medium text-lg
                ${loading ? 'bg-gray-400' : 'bg-primary hover:bg-opacity-90'}`}
            >
              {loading ? '创建中...' : '创建树洞'}
            </button>
          </form>

          <div className="mt-6 text-center">
            <Link to="/" className="text-gray-500 hover:text-primary">
              返回首页
            </Link>
          </div>
        </div>
      </div>
      <Footer />
    </div>
  );
};

export default Create; 