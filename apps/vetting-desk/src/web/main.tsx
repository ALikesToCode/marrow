import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@marrow/ui/styles.css';
import './styles.css';
import { VettingDeskApp } from './vetting-desk-app';

const root = document.getElementById('root');
if (root === null) throw new Error('The page has no #root element to render into.');
createRoot(root).render(
  <StrictMode>
    <VettingDeskApp />
  </StrictMode>,
);
