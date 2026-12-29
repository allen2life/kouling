import { Route, Routes } from 'react-router-dom';
import { HoleSessionLayout } from './context/HoleSessionContext';
import Home from './pages/Home';
import Room from './pages/Room';
import BurnSanctuary from './pages/BurnSanctuary';

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/hole/:holeId" element={<HoleSessionLayout />}>
        <Route index element={<Room />} />
        <Route path="burn" element={<BurnSanctuary />} />
      </Route>
      <Route path="*" element={<Home />} />
    </Routes>
  );
}
