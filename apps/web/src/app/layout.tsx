import type { Metadata } from 'next';
import './globals.css';
import { Providers } from '@/components/Providers';
import { Navbar } from '@/components/Navbar';
import { AiAssistantDrawer } from '@/components/AiAssistantDrawer';

export const metadata: Metadata = {
  title: 'MarketSphere — Multi-Vendor Commerce Platform',
  description:
    'Multi-vendor marketplace with atomic inventory reservations, sandbox payments, seller portal, admin governance, and grounded AI assistant.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen flex flex-col">
        <Providers>
          <Navbar />
          <main className="flex-1 mx-auto w-full max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
            {children}
          </main>
          <AiAssistantDrawer />
          <footer className="border-t border-slate-200 bg-white py-6 text-center text-xs text-slate-500">
            MarketSphere · Project 04 Multi-Vendor Commerce, Inventory &amp; Order Platform · Sandbox Mode (Synthetic Data Only)
          </footer>
        </Providers>
      </body>
    </html>
  );
}
