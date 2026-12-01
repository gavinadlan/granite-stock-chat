import { lazy, Suspense } from 'react';
import { BrowserRouter as Router, Routes, Route } from 'react-router-dom';
import { Toaster } from '@/components/ui/toaster';
import { AuthProvider } from '@/hooks/useAuth';
import { ProtectedRoute } from '@/components/ProtectedRoute';
import Index from './pages/Index';
import '@/lib/aws-config'; // Initialize AWS Amplify

// Public; lazy so the chart library stays out of the landing and chat bundle.
const StockDetail = lazy(() => import('./pages/StockDetail'));
// Own chunks: only the landing page is in the main bundle. The chat (with the markdown renderer), the auth
// forms and the account pages load when opened.
const Chat = lazy(() => import('./pages/Chat'));
const Login = lazy(() => import('./pages/Login'));
const Register = lazy(() => import('./pages/Register'));
const ForgotPassword = lazy(() => import('./pages/ForgotPassword'));
const NotFound = lazy(() => import('./pages/NotFound'));
const UserProfile = lazy(() => import('@/components/UserProfile').then((m) => ({ default: m.UserProfile })));
const SettingsPage = lazy(() => import('@/components/SettingsPage').then((m) => ({ default: m.SettingsPage })));

function App() {
  return (
    <AuthProvider>
      <Router>
        <div className="min-h-screen bg-background">
          {/* One boundary for every lazy route; pages render their own loading states. */}
          <Suspense fallback={null}>
          <Routes>
            <Route path="/" element={<Index />} />
            <Route path="/login" element={<Login />} />
            <Route path="/register" element={<Register />} />
            <Route path="/forgot-password" element={<ForgotPassword />} />
            <Route 
              path="/chat" 
              element={
                <ProtectedRoute>
                  <Chat />
                </ProtectedRoute>
              } 
            />
            <Route 
              path="/profile" 
              element={
                <ProtectedRoute>
                  <UserProfile />
                </ProtectedRoute>
              } 
            />
            <Route 
              path="/settings" 
              element={
                <ProtectedRoute>
                  <SettingsPage />
                </ProtectedRoute>
              } 
            />
            <Route
              path="/stock/:symbol"
              element={<StockDetail />}
            />
            <Route path="*" element={<NotFound />} />
          </Routes>
          </Suspense>
          <Toaster />
        </div>
      </Router>
    </AuthProvider>
  );
}

export default App;