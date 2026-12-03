import type { ReactNode } from 'react';
import Kiosk from '../Kiosk';

export default function KioskTabletLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <>
      <Kiosk />
      {children}
    </>
  );
}
