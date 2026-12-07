import { useEffect } from 'react';
import { HashRouter, Routes, Route } from 'react-router-dom';
import { SpotsProvider } from './lib/spotStore';
import { startAutoSync } from './lib/autoSync';
import { ErrorBoundary } from './components/ErrorBoundary';
import { TabBar } from './components/TabBar';
import HomePage from './pages/HomePage';
import SearchPage from './pages/SearchPage';
import AccountPage from './pages/AccountPage';
import SpotPage from './pages/SpotPage';
import DayPage from './pages/DayPage';

// HashRouter so a static host (or file://) never needs URL rewrites.
export default function App() {
  // Sync on start, on returning to the app, and after edits settle.
  useEffect(() => startAutoSync(), []);
  return (
    <SpotsProvider>
      <HashRouter>
        <div className="app-frame">
          <div className="app-content">
            <Routes>
              <Route
                path="/"
                element={
                  <ErrorBoundary label="Home">
                    <HomePage />
                  </ErrorBoundary>
                }
              />
              <Route
                path="/search"
                element={
                  <ErrorBoundary label="Search">
                    <SearchPage />
                  </ErrorBoundary>
                }
              />
              <Route
                path="/account"
                element={
                  <ErrorBoundary label="Account">
                    <AccountPage />
                  </ErrorBoundary>
                }
              />
              <Route
                path="/day"
                element={
                  <ErrorBoundary label="Day compare">
                    <DayPage />
                  </ErrorBoundary>
                }
              />
              <Route
                path="/spot/:id"
                element={
                  <ErrorBoundary label="Spot">
                    <SpotPage />
                  </ErrorBoundary>
                }
              />
            </Routes>
          </div>
          <TabBar />
        </div>
      </HashRouter>
    </SpotsProvider>
  );
}
