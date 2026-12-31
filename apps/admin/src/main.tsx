import { Boundary, ToastProvider } from '@flicker/ui';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './main.css';

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root');
createRoot(root).render(
  <StrictMode>
    <ToastProvider>
      <Boundary>
        <App />
      </Boundary>
    </ToastProvider>
  </StrictMode>,
);
