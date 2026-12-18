import React from 'react';
import { ReleaseCenterSection } from '../components/ReleaseCenterSection';

export const ReleaseCenterView: React.FC = () => {
  return (
    <div className="max-w-7xl mx-auto px-4 lg:px-8 py-6">
      <ReleaseCenterSection variant="adaptive" />
    </div>
  );
};
