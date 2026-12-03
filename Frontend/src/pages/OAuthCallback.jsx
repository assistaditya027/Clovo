import { useContext, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import axios from 'axios';
import { toast } from 'react-toastify';
import { ShopContext } from '../context/ShopContext';

const normalizeRedirect = (value) => {
  const text = String(value || '').trim();
  if (!text.startsWith('/') || text.startsWith('//')) return '/';
  if (text.length > 200) return '/';
  return text;
};

const OAuthCallback = () => {
  const { setToken, backendUrl } = useContext(ShopContext);
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const code = params.get('code');
    const redirect = normalizeRedirect(params.get('redirect') || '/');

    if (!code) {
      toast.error('OAuth login failed. Please try again.');
      navigate('/login', { replace: true });
      return;
    }

    let cancelled = false;
    const apiBase = backendUrl ? backendUrl.replace(/\/+$/, '') : '';

    axios
      .post(`${apiBase}/api/user/oauth/exchange`, { code }, { withCredentials: true })
      .then(({ data }) => {
        if (cancelled) return;
        if (data?.success && data?.token) {
          setToken(data.token);
          navigate(redirect, { replace: true });
        } else {
          toast.error('OAuth login failed. Please try again.');
          navigate('/login', { replace: true });
        }
      })
      .catch(() => {
        if (cancelled) return;
        toast.error('OAuth login failed. Please try again.');
        navigate('/login', { replace: true });
      });

    return () => {
      cancelled = true;
    };
  }, [location.search, navigate, setToken, backendUrl]);

  return (
    <div className="min-h-[60vh] flex items-center justify-center text-sm text-gray-500 dark:text-gray-400">
      Signing you in...
    </div>
  );
};

export default OAuthCallback;
