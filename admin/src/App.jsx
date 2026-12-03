import React, { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import Navbar from './components/Navbar';
import Sidebar from './components/Sidebar';
import { Routes, Route, Navigate } from 'react-router-dom';
import Add from './pages/Add';
import List from './pages/List';
import Orders from './pages/Orders';
import Edit from './pages/Edit';
import Login from './pages/Login';
import { ToastContainer } from 'react-toastify';
import 'react-toastify/dist/ReactToastify.css';

axios.defaults.withCredentials = true;

export const backendUrl = (import.meta.env.VITE_BACKEND_URL || '').replace(/\/+$/, '');

const App = () => {
  const [token, setToken] = useState('');
  const [authChecking, setAuthChecking] = useState(true);
  const refreshPromiseRef = useRef(null);

  useEffect(() => {
    try {
      localStorage.removeItem('token');
    } catch {
      // ignore storage errors
    }

    let cancelled = false;
    axios
      .post(`${backendUrl}/api/user/admin/refresh`, {}, { withCredentials: true })
      .then(({ data }) => {
        if (!cancelled && data?.success && data?.token) {
          setToken(data.token);
        }
      })
      .catch(() => {
        // Not signed in
      })
      .finally(() => {
        if (!cancelled) setAuthChecking(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const interceptorId = axios.interceptors.response.use(
      (response) => response,
      async (error) => {
        const original = error?.config;
        const url = String(original?.url || '');
        const isAuthEndpoint =
          url.includes('/api/user/admin/login') ||
          url.includes('/api/user/admin/refresh') ||
          url.includes('/api/user/admin/logout');

        if (error?.response?.status !== 401 || !original || original._retry || isAuthEndpoint) {
          return Promise.reject(error);
        }

        original._retry = true;
        try {
          if (!refreshPromiseRef.current) {
            refreshPromiseRef.current = axios
              .post(`${backendUrl}/api/user/admin/refresh`, {}, { withCredentials: true })
              .then(({ data }) => (data?.success && data?.token ? data.token : null))
              .finally(() => {
                refreshPromiseRef.current = null;
              });
          }

          const newToken = await refreshPromiseRef.current;
          if (!newToken) return Promise.reject(error);

          setToken(newToken);
          original.headers = original.headers || {};
          original.headers.token = newToken;
          return axios(original);
        } catch {
          return Promise.reject(error);
        }
      },
    );

    return () => axios.interceptors.response.eject(interceptorId);
  }, []);

  if (authChecking) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 text-sm text-gray-500">
        Checking session...
      </div>
    );
  }

  return (
    <div className="bg-gray-50 min-h-screen">
      <ToastContainer />
      {token === '' ? (
        <Login setToken={setToken} />
      ) : (
        <div className="flex flex-col min-h-screen">
          <Navbar setToken={setToken} token={token} />
          <div className="flex flex-col sm:flex-row flex-1">
            <Sidebar />
            <main className="flex-1 min-w-0 px-4 sm:px-8 lg:px-10 py-6 sm:py-8 text-gray-600 text-base">
              <Routes>
                <Route path="/add" element={<Add token={token} setToken={setToken} />} />
                <Route path="/list" element={<List token={token} setToken={setToken} />} />
                <Route path="/orders" element={<Orders token={token} setToken={setToken} />} />
                <Route path="/edit" element={<Navigate to="/list" replace />} />
                <Route path="/edit/:id" element={<Edit token={token} setToken={setToken} />} />
                <Route path="*" element={<Navigate to="/list" replace />} />
              </Routes>
            </main>
          </div>
        </div>
      )}
    </div>
  );
};

export default App;
