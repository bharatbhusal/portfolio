import React, { Suspense } from "react";
import HeroSection from "@/components/home/HeroSection";

const Home: React.FC = () => {
  return (
    <Suspense>
      <HeroSection />
    </Suspense>
  );
};

export default Home;
