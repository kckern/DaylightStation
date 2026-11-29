// The real Economy Admin pages (economy module's public admin entry) inside the
// same theme provider, router and notifications the AdminApp uses, against the
// harness server's real admin API. The real Admin layout (header, nav, Admin.scss) without the sign-in boundary: the pages and their behaviour are what is under test.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { Notifications } from '@mantine/notifications';
import '@mantine/core/styles.css';
import '@mantine/notifications/styles.css';
import { AppThemeProvider } from '../../../frontend/src/lib/ui/AppThemeProvider.jsx';
import { ADMIN_PACK } from '../../../frontend/src/modules/Admin/adminTheme.js';
import AdminLayout from '../../../frontend/src/modules/Admin/AdminLayout.jsx';
import { installRootTokens } from '../../../frontend/src/lib/theme/installRootTokens.js';
import {
  EconomyOverview, EconomyKids, EconomyWaiting, EconomyLedger, EconomySettings, EconomyCorrections, EconomyWhy, EconomyRollout,
} from '../../../__app_modules/money/economy/browser/admin.mjs';

installRootTokens();

createRoot(document.getElementById('root')).render(
  <AppThemeProvider pack={ADMIN_PACK} className="admin-theme" scopeId="admin-theme" forceColorScheme="dark">
    <div id="admin-portals" />
    <Notifications position="bottom-right" autoClose={3000} />
    <BrowserRouter>
      <Routes>
        <Route path="/admin" element={<AdminLayout />}>
          <Route path="/admin/economy" element={<EconomyOverview />} />
          <Route path="/admin/economy/kids" element={<EconomyKids />} />
          <Route path="/admin/economy/kids/:id" element={<EconomyKids />} />
          <Route path="/admin/economy/waiting" element={<EconomyWaiting />} />
          <Route path="/admin/economy/ledger" element={<EconomyLedger />} />
          <Route path="/admin/economy/settings" element={<EconomySettings />} />
          <Route path="/admin/economy/settings/:area" element={<EconomySettings />} />
          <Route path="/admin/economy/corrections" element={<EconomyCorrections />} />
          <Route path="/admin/economy/why" element={<EconomyWhy />} />
          <Route path="/admin/economy/rollout" element={<EconomyRollout />} />
        </Route>
      </Routes>
    </BrowserRouter>
  </AppThemeProvider>,
);
