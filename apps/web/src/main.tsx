import { Boundary } from '@flicker/ui';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { keepInstallOffer } from './base-records/install-offer';
import './main.css';
import { installServiceWorker } from './offline/client';

installServiceWorker();
keepInstallOffer();

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root');
createRoot(root).render(
  <StrictMode>
    <Boundary safe="Your saved work is safe.">
      <App />
    </Boundary>
  </StrictMode>,
);
