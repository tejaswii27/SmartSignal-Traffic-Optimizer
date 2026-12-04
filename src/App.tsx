/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, useEffect, useRef } from 'react';
import { 
  Activity, 
  ArrowUp, 
  ArrowDown, 
  ArrowLeft, 
  ArrowRight, 
  Play, 
  Pause, 
  RotateCcw,
  GitBranch,
  Timer,
  Car,
  AlertTriangle,
  Siren
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { Direction, Intersection, LaneState, Edge } from './types';
import { 
  calculatePriority, 
  calculateGreenTime, 
  selectGreenSignal,
  PASS_RATE,
  getInitialGraph,
  MIN_GREEN_TIME,
  MAX_GREEN_TIME,
  YELLOW_PHASE_TIME,
  EMA_ALPHA
} from './utils/trafficLogic';

export default function App() {
  const [nodes, setNodes] = useState<Intersection[]>([]);
  const [edges, setEdges] = useState<Edge[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string>('a');
  const [isPlaying, setIsPlaying] = useState(false);
  const [speed, setSpeed] = useState(2000); // Default slower for demo
  const [logs, setLogs] = useState<string[]>([]);
  const [stepCount, setStepCount] = useState(0);
  const [activeCases, setActiveCases] = useState<{type: string, msg: string}[]>([]);
  const simulationRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    const { nodes: initialNodes, edges: initialEdges } = getInitialGraph();
    setNodes(initialNodes);
    setEdges(initialEdges);
  }, []);

  const addLog = (msg: string) => {
    setLogs(prev => [msg, ...prev].slice(0, 30));
  };

  const handleNextStep = () => {
    setNodes(prevNodes => {
      const nodeMap = new Map<string, Intersection>(prevNodes.map(n => [n.id, n]));
      const cases: {type: string, msg: string}[] = [];

      // 1. Projection & Logic Phase (Transitions)
      const nodeIntent = prevNodes.map(node => {
        let nextSelected = node.selectedSignal || 'North';
        let nextPhase = node.phase;
        let nextPhaseTimer = node.phaseTimer + 1;
        let nextMinGreenTimer = node.minGreenTimer + 1;

        const bestDirection = selectGreenSignal(node);

        // Transition Logic:
        // Transition to YELLOW if:
        // - Best direction has changed OR emergency override active OR MAX_GREEN_TIME reached
        // - AND we are currently in GREEN
        // - AND we've satisfied MIN_GREEN_TIME
        if (node.phase === 'green') {
          const isSelectedTarget = bestDirection === node.selectedSignal;
          const isEmergencyBypass = node.emergencyDirection && node.emergencyDirection !== node.selectedSignal;
          const isMaxGreenReached = node.phaseTimer >= MAX_GREEN_TIME;
          
          const shouldSwitch = (!isSelectedTarget && node.minGreenTimer >= MIN_GREEN_TIME) || isEmergencyBypass || isMaxGreenReached;

          if (shouldSwitch) { 
             nextPhase = 'yellow';
             nextPhaseTimer = 0;
             const reason = isMaxGreenReached ? 'Max Green Reached' : isEmergencyBypass ? 'Emergency Override' : 'Priority Shift';
             cases.push({ type: 'Phase Transition', msg: `${node.name}: ${reason}. Switching to YELLOW.` });
          }
        } else if (node.phase === 'yellow') {
          // Transition to GREEN if yellow phase is done
          if (node.phaseTimer >= YELLOW_PHASE_TIME - 1) { 
             nextPhase = 'green';
             nextPhaseTimer = 0;
             nextMinGreenTimer = 0; // Ensures min green time during recovery if emergency just ended
             nextSelected = bestDirection;
             cases.push({ type: 'Phase Commit', msg: `${node.name}: Signal turned GREEN for ${bestDirection}.` });
          }
        }

        // Only clear vehicles in GREEN phase
        const potentialToClear = (nextPhase === 'green' && node.selectedSignal) 
          ? Math.min(node.lanes[node.selectedSignal].vehicleCount, PASS_RATE)
          : 0;

        return { id: node.id, intentSelected: nextSelected, nextPhase, nextPhaseTimer, nextMinGreenTimer, potentialToClear };
      });

      // 2. Negotiation (Flow across edges)
      const edgeMoves = edges.map(edge => {
        const sourceIntent = nodeIntent.find(o => o.id === edge.fromUid)!;
        const targetNode = nodeMap.get(edge.toUid)!;
        
        // Flow only happens if source node has green in that direction
        const sourceNode = nodeMap.get(edge.fromUid)!;
        if (sourceNode.selectedSignal === edge.fromDir && sourceNode.phase === 'green') {
           const targetLane = targetNode.lanes[edge.toDir];
           const availableSpace = targetLane.maxCapacity - targetLane.vehicleCount;
           const actualToMove = Math.min(sourceIntent.potentialToClear, availableSpace, PASS_RATE);
           
           if (actualToMove < sourceIntent.potentialToClear && availableSpace < 5) {
              cases.push({ type: 'Backpressure', msg: `${targetNode.name} full: Blocking flow from ${sourceNode.name}` });
           }

           return { ...edge, amount: actualToMove };
        }
        return { ...edge, amount: 0 };
      });

      setActiveCases(cases);

      // 3. Commit Phase
      return prevNodes.map(node => {
        const intent = nodeIntent.find(o => o.id === node.id)!;
        const nextLanes = { ...node.lanes };
        const incomingMoves = edgeMoves.filter(e => e.toUid === node.id);
        
        (Object.keys(nextLanes) as Direction[]).forEach(dir => {
          const lane = { ...nextLanes[dir] };
          let flowOut = 0;

          if (dir === node.selectedSignal && node.phase === 'green') {
            const totalLeft = edgeMoves.filter(e => e.fromUid === node.id && e.fromDir === dir).reduce((sum, e) => sum + e.amount, 0);
            const leavesGrid = edges.find(e => e.fromUid === node.id && e.fromDir === dir) === undefined;
            flowOut = leavesGrid ? intent.potentialToClear : totalLeft;
          }

          const moveFromNeighbor = incomingMoves.find(m => m.toDir === dir);
          const flowIn = moveFromNeighbor ? moveFromNeighbor.amount : 0;
          
          // Data-Driven Arrival: Baseline random + flowIn
          const naturalArrival = 1; 
          const currentInflow = flowIn + naturalArrival;
          
          // --- EMA & PREDICTION PIPELINE ---
          // Update Exponential Moving Average (EMA) to filter noise
          const alpha = EMA_ALPHA;
          lane.arrivalRateEMA = lane.arrivalRateEMA === 0 
            ? currentInflow 
            : (alpha * currentInflow) + ((1 - alpha) * lane.arrivalRateEMA);
          
          lane.previousCount = lane.vehicleCount;

          // --- CAPACITY & FLOW COMMIT ---
          // Enforce hard capacity capping to prevent unrealistic city block overflowing
          const potentialNewCount = lane.vehicleCount - flowOut + flowIn + naturalArrival;
          if (potentialNewCount > lane.maxCapacity) {
             cases.push({ type: 'Capacity Overflow', msg: `${node.name} (${dir}): Max capacity exceeded. Capping volume.` });
          }
          lane.vehicleCount = Math.max(0, Math.min(lane.maxCapacity, potentialNewCount));
          
          lane.arrivalRate = currentInflow;
          lane.outflowRate = flowOut;
          lane.isCongested = (lane.vehicleCount / lane.maxCapacity) > 0.8;

          // Proactive priority component: Current Load + Observation-based Inflow Trend
          lane.predictedVehicles = lane.vehicleCount + lane.arrivalRateEMA; 
          lane.waitingTime = (dir === node.selectedSignal && node.phase === 'green') ? 0 : lane.waitingTime + 1;
          lane.priorityScore = calculatePriority(lane);
          
          nextLanes[dir] = lane;
        });

        const totalCleared = edgeMoves.filter(e => e.fromUid === node.id).reduce((sum, e) => sum + e.amount, 0);

        return {
          ...node,
          lanes: nextLanes,
          selectedSignal: intent.intentSelected,
          phase: intent.nextPhase,
          phaseTimer: intent.nextPhaseTimer,
          minGreenTimer: intent.nextMinGreenTimer,
          totalVehiclesCleared: node.totalVehiclesCleared + totalCleared
        };
      });
    });
    setStepCount(prev => prev + 1);
  };

  const toggleEmergency = (direction: Direction) => {
    setNodes(prev => prev.map(n => {
      if (n.id === selectedNodeId) {
        const newVal = n.emergencyDirection === direction ? null : direction;
        if (newVal) addLog(`MANUAL_OVERRIDE: ${n.name} -> ${direction}`);
        const updatedNode = { ...n, emergencyDirection: newVal };
        // Immediately update selection so signal lights change on map instantly
        updatedNode.selectedSignal = selectGreenSignal(updatedNode);
        return updatedNode;
      }
      return n;
    }));
  };

  const togglePlay = () => setIsPlaying(!isPlaying);

  useEffect(() => {
    if (isPlaying) {
      simulationRef.current = setInterval(handleNextStep, speed);
    } else {
      if (simulationRef.current) clearInterval(simulationRef.current);
    }
    return () => { if (simulationRef.current) clearInterval(simulationRef.current); };
  }, [isPlaying, speed]);

  const resetSimulation = () => {
    setIsPlaying(false);
    const { nodes: initialNodes } = getInitialGraph();
    setNodes(initialNodes);
    setLogs([]);
    setStepCount(0);
    setActiveCases([]);
  };

  const selectedNode = nodes.find(n => n.id === selectedNodeId) || nodes[0];

  if (nodes.length === 0) return null;

  return (
    <div className="min-h-screen bg-viz-bg text-dash-ink font-sans selection:bg-dash-accent selection:text-white flex flex-col p-8 overflow-hidden pointer-events-auto">
      
      {/* Header */}
      <header className="flex justify-between items-center mb-8 px-2">
        <div className="flex items-center gap-4">
          <div className="w-10 h-10 rounded-xl bg-dash-accent flex items-center justify-center shadow-[0_0_20px_rgba(59,130,246,0.5)]">
            <Activity className="text-white" size={20} />
          </div>
          <div>
            <h1 className="text-xl font-extrabold tracking-tight uppercase leading-none">
              Traffic Mesh <span className="text-dash-accent">v2.0</span>
            </h1>
            <p className="text-[10px] font-mono opacity-50 uppercase tracking-[0.2em] mt-1">Global Command & Control Mesh</p>
          </div>
        </div>
        
        <div className="flex gap-6 items-center">
          <div className="text-right border-r border-dash-line pr-6">
            <p className="col-header">Phase Status</p>
            <div className="flex items-center gap-2 justify-end">
              <div className={`w-2 h-2 rounded-full ${nodes[0]?.phase === 'green' ? 'bg-green-500 animate-pulse' : nodes[0]?.phase === 'yellow' ? 'bg-yellow-500 animate-pulse' : 'bg-slate-500'}`} />
              <p className="font-mono text-xs font-bold uppercase">{nodes[0]?.phase || 'IDLE'}</p>
            </div>
          </div>
          <div className="text-right">
            <p className="col-header">Cycle Index</p>
            <p className="font-mono text-lg leading-none font-bold text-dash-accent">{String(stepCount).padStart(5, '0')}</p>
          </div>
        </div>
      </header>

      {/* Main Layout */}
      <main className="grid grid-cols-[540px_1fr] gap-8 flex-grow overflow-hidden">
        
        {/* Left: Enhanced Visualization */}
        <div className="flex flex-col gap-6 overflow-hidden">
          
          {/* Bigger Graph Map */}
          <div className="glass-card h-[500px] relative overflow-hidden p-1 group">
             <div className="absolute inset-0 opacity-10 grid-pattern group-hover:opacity-20 transition-opacity" />
             
             {/* Legend */}
             <div className="absolute top-4 right-4 border border-dash-line bg-dash-bg/80 backdrop-blur-md px-3 py-2 z-30 space-y-2 rounded-lg shadow-xl">
                <div className="flex items-center gap-3">
                   <div className="flex items-center gap-1.5">
                     <div className="w-2 h-2 rounded-full bg-green-500 shadow-[0_0_8px_#22c55e]" />
                     <span className="text-[9px] font-mono uppercase font-bold text-dash-ink">Green</span>
                   </div>
                   <div className="flex items-center gap-1.5">
                     <div className="w-2 h-2 rounded-full bg-yellow-500 shadow-[0_0_8px_#eab308]" />
                     <span className="text-[9px] font-mono uppercase font-bold text-dash-ink">Yellow</span>
                   </div>
                   <div className="flex items-center gap-1.5">
                     <div className="w-2 h-2 rounded-full bg-red-500 shadow-[0_0_8px_#ef4444]" />
                     <span className="text-[9px] font-mono uppercase font-bold text-dash-ink">Red</span>
                   </div>
                </div>
                <div className="space-y-1">
                   <p className="text-[8px] font-mono uppercase opacity-50 font-bold">Traffic Intensity</p>
                   <div className="w-full h-1.5 bg-gradient-to-r from-blue-500 via-green-500 via-yellow-500 to-red-500 rounded-full" />
                </div>
             </div>
             
             {/* Scale the nodes to fit the 500x500 container */}
             <div className="absolute inset-0 scale-[0.9] origin-center">
               {/* Edges */}
               <svg className="absolute inset-0 w-full h-full pointer-events-none">
                  <defs>
                    <marker id="arrowhead" markerWidth="10" markerHeight="7" refX="28" refY="3.5" orient="auto">
                      <polygon points="0 0, 10 3.5, 0 7" fill="currentColor" />
                    </marker>
                    <filter id="glow">
                      <feGaussianBlur stdDeviation="2" result="coloredBlur"/>
                      <feMerge>
                        <feMergeNode in="coloredBlur"/>
                        <feMergeNode in="SourceGraphic"/>
                      </feMerge>
                    </filter>
                  </defs>
                  {edges.map((edge, i) => {
                    const from = nodes.find(n => n.id === edge.fromUid)!;
                    const to = nodes.find(n => n.id === edge.toUid)!;
                    const flow = Math.min(5, to.lanes[edge.toDir].arrivalRate); 
                    const heat = flow / 5; 
                    
                    let strokeColor = "#334155";
                    if (flow > 0) {
                      if (heat < 0.3) strokeColor = "#3b82f6";
                      else if (heat < 0.6) strokeColor = "#22c55e";
                      else if (heat < 0.8) strokeColor = "#eab308";
                      else strokeColor = "#ef4444";
                    }

                    return (
                      <g key={i}>
                        <line 
                          x1={from.pos.x} y1={from.pos.y} 
                          x2={to.pos.x} y2={to.pos.y} 
                          stroke={flow > 0 ? strokeColor : "#1E293B"} 
                          strokeWidth={flow > 0 ? 2 + heat * 4 : 1.5} 
                          strokeDasharray={flow > 0 ? "none" : "6 4"}
                          markerEnd="url(#arrowhead)"
                          className="transition-all duration-1000"
                          style={{ 
                            opacity: flow > 0 ? 0.7 + heat * 0.3 : 0.2,
                            color: flow > 0 ? strokeColor : "#1E293B",
                            filter: flow > 3 ? 'url(#glow)' : 'none'
                          }}
                        />
                        {flow > 0 && (
                          <motion.circle
                            r={3 + heat * 2}
                            fill={strokeColor}
                            initial={{ offset: 0 }}
                            animate={{ 
                                cx: [from.pos.x, to.pos.x],
                                cy: [from.pos.y, to.pos.y]
                            }}
                            transition={{ 
                                duration: 2.5 / (0.6 + heat), 
                                repeat: Infinity, 
                                ease: "linear" 
                            }}
                            style={{ filter: 'url(#glow)', opacity: 0.8 }}
                          />
                        )}
                      </g>
                    );
                  })}
               </svg>

               {/* Nodes */}
               {nodes.map(node => (
                 <motion.div
                   key={node.id}
                   whileHover={{ scale: 1.2, zIndex: 100 }}
                   onClick={() => setSelectedNodeId(node.id)}
                   style={{ left: node.pos.x, top: node.pos.y }}
                   className={`absolute -translate-x-1/2 -translate-y-1/2 w-16 h-16 rounded-2xl border-2 cursor-pointer transition-all flex flex-col items-center justify-center
                     ${selectedNodeId === node.id 
                        ? 'bg-slate-900 text-white border-dash-accent shadow-[0_0_30px_rgba(59,130,246,0.3)] z-30' 
                        : 'bg-dash-bg/60 backdrop-blur-md border-dash-line z-10 hover:border-slate-400 shadow-xl'}
                   `}
                 >
                   {/* High Visibility Signal Indicators */}
                   <div className="absolute inset-0 pointer-events-none">
                      {(['North', 'South', 'West', 'East'] as Direction[]).map(dir => {
                        const isSelected = node.selectedSignal === dir;
                        let colorClass = 'bg-red-500/30';
                        let shadowClass = '';

                        if (isSelected) {
                          if (node.phase === 'green') {
                            colorClass = 'bg-green-500 scale-110';
                            shadowClass = 'shadow-[0_0_12px_#22c55e]';
                          } else if (node.phase === 'yellow') {
                            colorClass = 'bg-yellow-500 scale-110';
                            shadowClass = 'shadow-[0_0_12px_#eab308]';
                          }
                        }

                        const posClasses: Record<Direction, string> = {
                          North: 'absolute -top-3 left-1/2 -translate-x-1/2',
                          South: 'absolute -bottom-3 left-1/2 -translate-x-1/2',
                          West: 'absolute top-1/2 -left-3 -translate-y-1/2',
                          East: 'absolute top-1/2 -right-3 -translate-y-1/2',
                        };

                        return (
                          <div key={dir} className={`${posClasses[dir]} w-4 h-4 rounded-full border-4 border-[#020617] transition-all duration-500 ${colorClass} ${shadowClass}`} />
                        );
                      })}
                   </div>

                   <span className="font-mono text-xs font-black uppercase tracking-tighter">{node.id}</span>
                   <AnimatePresence>
                     {node.emergencyDirection && (
                       <motion.div 
                        initial={{ scale: 0, rotate: -45 }}
                        animate={{ scale: 1, rotate: 0 }}
                        exit={{ scale: 0 }}
                        className="absolute -top-6 -right-6 bg-red-600 text-white w-8 h-8 rounded-full flex items-center justify-center shadow-2xl z-50 border-4 border-[#020617]"
                       >
                          <Siren size={16} className="animate-pulse" />
                       </motion.div>
                     )}
                   </AnimatePresence>
                 </motion.div>
               ))}
             </div>
          </div>

          {/* Logic Status / Explainer */}
          <div className="glass-card p-6 flex-grow flex flex-col gap-4 overflow-hidden">
             <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                   <Timer size={14} className="text-dash-accent" />
                   <h3 className="text-[10px] font-bold uppercase tracking-widest text-slate-400">Mesh Diagnostics</h3>
                </div>
                <div className="px-2 py-0.5 rounded-full bg-dash-accent/10 border border-dash-accent/20 text-[9px] font-bold text-dash-accent">LIVE</div>
             </div>
             
             <div className="flex-grow overflow-y-auto scrollbar-hide space-y-3">
                <AnimatePresence mode="popLayout">
                    {activeCases.map((c, i) => (
                      <motion.div 
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.95 }}
                        key={c.msg} 
                        className="flex gap-4 items-center bg-slate-800/20 p-3 rounded-xl border border-slate-700/30 group hover:border-dash-accent/30 transition-colors"
                      >
                         <div className={`w-2 h-2 rounded-full shrink-0 ${c.type === 'Emergency' ? 'bg-red-500' : c.type === 'Backpressure' ? 'bg-amber-500' : 'bg-dash-accent'}`} />
                         <div>
                            <div className="font-mono text-[9px] text-slate-500 uppercase font-extrabold mb-0.5">{c.type} Detect</div>
                            <p className="text-[12px] leading-snug font-medium text-slate-200">{c.msg}</p>
                         </div>
                      </motion.div>
                    ))}
                    {activeCases.length === 0 && (
                      <div className="h-full flex flex-col items-center justify-center opacity-30 gap-2 border-2 border-dashed border-slate-800 rounded-2xl py-8">
                        <GitBranch size={24} />
                        <p className="text-[11px] font-bold uppercase tracking-widest">Steady State Equilibrium</p>
                      </div>
                    )}
                </AnimatePresence>
             </div>
          </div>

          {/* Control Bar */}
          <div className="glass-card p-6 flex flex-col gap-6">
             <div className="flex items-center gap-6">
                <div className="flex-grow space-y-2">
                   <div className="flex justify-between font-mono text-[10px] uppercase font-bold text-slate-400">
                      <span>Temporal Velocity</span>
                      <span>{speed}ms <span className="opacity-40">/ tick</span></span>
                   </div>
                   <input 
                     type="range" min="500" max="4000" step="500"
                     value={speed} onChange={(e) => setSpeed(Number(e.target.value))}
                     className="w-full accent-dash-accent h-2 bg-slate-800 rounded-lg cursor-pointer"
                   />
                </div>
                <div className="grid grid-cols-2 gap-2 shrink-0">
                  <button 
                    onClick={togglePlay} 
                    className={`h-12 px-6 rounded-xl font-mono text-[11px] font-black uppercase transition-all flex items-center justify-center gap-3 active:scale-95
                      ${isPlaying 
                        ? 'bg-slate-800 text-white hover:bg-slate-700' 
                        : 'bg-dash-accent text-white hover:bg-blue-600 shadow-[0_0_20px_rgba(59,130,246,0.2)]'}
                    `}
                  >
                    {isPlaying ? <Pause size={16} /> : <Play size={16} fill="currentColor" />}
                    {isPlaying ? 'Halt' : 'Resume'}
                  </button>
                  <button onClick={handleNextStep} className="h-12 w-12 rounded-xl bg-slate-800 text-white hover:bg-slate-700 transition-all flex items-center justify-center active:scale-95">
                    <RotateCcw size={18} />
                  </button>
                </div>
             </div>
          </div>
        </div>

        {/* Right: Detailed Analysis */}
        <div className="flex flex-col gap-6 overflow-hidden">
          
          {/* Active Node Stats */}
          <div className="glass-card p-8 relative overflow-hidden">
            <div className="absolute top-0 right-0 w-32 h-32 bg-dash-accent/5 rounded-full -translate-y-1/2 translate-x-1/2 blur-2xl" />
            <div className="flex justify-between items-start relative z-10">
              <div>
                <p className="text-[10px] uppercase tracking-[0.2em] font-bold text-slate-500 mb-2 font-mono">Tracing Segment</p>
                <div className="flex items-center gap-4">
                  <div className="w-12 h-12 bg-slate-800 rounded-2xl flex items-center justify-center text-xl font-black text-white">
                    {selectedNode.id.toUpperCase()}
                  </div>
                  <div>
                    <h2 className="text-3xl font-black uppercase tracking-tight text-white">{selectedNode.name}</h2>
                    <div className="flex gap-4 items-center">
                       <p className="text-[9px] font-mono opacity-40 uppercase">Load Balance: {((Object.values(selectedNode.lanes) as LaneState[]).reduce((s,l) => s + l.vehicleCount, 0) / 240 * 100).toFixed(0)}%</p>
                       <p className="text-[9px] font-mono text-dash-accent uppercase">Predictive Load: {((Object.values(selectedNode.lanes) as LaneState[]).reduce((s,l) => s + l.predictedVehicles, 0) / 240 * 100).toFixed(0)}%</p>
                    </div>
                  </div>
                </div>
              </div>
              <div className="text-right flex gap-8">
                <div>
                  <p className="text-[10px] uppercase font-bold text-slate-500 font-mono mb-1">Signal Phase</p>
                  <p className={`text-xl font-black uppercase leading-none ${selectedNode.phase === 'green' ? 'text-green-500' : 'text-yellow-500'}`}>
                    {selectedNode.phase}
                    <span className="text-[10px] opacity-40 ml-2">T+{selectedNode.phaseTimer}s</span>
                  </p>
                </div>
                <div>
                  <p className="text-[10px] uppercase font-bold text-slate-500 font-mono mb-1">Inflow Statistics</p>
                  <p className="text-4xl font-black tabular-nums text-white leading-none">
                    {selectedNode.totalVehiclesCleared.toFixed(0)}
                    <span className="text-[10px] uppercase opacity-30 ml-2 font-bold tracking-widest">units</span>
                  </p>
                </div>
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-6">
            
            {/* Table */}
            <div className="glass-card overflow-hidden">
              <table className="w-full border-collapse">
                <thead>
                  <tr className="bg-slate-800/40 border-b border-dash-line">
                    <th className="p-4 text-left col-header">Quadrant</th>
                    <th className="p-4 text-left col-header">Predictive Load</th>
                    <th className="p-4 text-left col-header">Net Flow</th>
                    <th className="p-4 text-left col-header">Latency</th>
                    <th className="p-4 text-left col-header">Rank</th>
                    <th className="p-4 text-center col-header">Override</th>
                  </tr>
                </thead>
                <tbody>
                  {(Object.values(selectedNode.lanes) as LaneState[]).map(lane => (
                    <tr 
                      key={lane.direction}
                      className={`data-row border-b border-dash-line last:border-0 transition-all ${selectedNode.selectedSignal === lane.direction ? 'bg-dash-accent/5' : ''} ${lane.isCongested ? 'bg-red-500/5' : ''}`}
                    >
                      <td className="p-4">
                        <div className="flex items-center gap-3">
                           <div className={`w-2.5 h-2.5 rounded-full shadow-lg ${selectedNode.selectedSignal === lane.direction ? (selectedNode.phase === 'green' ? 'bg-green-500 shadow-green-500/50 animate-pulse' : 'bg-yellow-500 shadow-yellow-500/50 animate-pulse') : 'bg-red-500/20'}`} />
                           <span className={`text-sm font-bold uppercase tracking-tight ${selectedNode.selectedSignal === lane.direction ? 'text-white' : 'text-slate-400'}`}>{lane.direction}</span>
                           {lane.isCongested && <AlertTriangle size={12} className="text-red-500 animate-bounce" />}
                        </div>
                      </td>
                      <td className="p-4">
                         <div className="flex items-center gap-4">
                           <div className="flex flex-col">
                              <span className="font-mono text-sm font-bold text-white">{lane.vehicleCount}</span>
                              <span className="text-[9px] font-bold text-dash-accent opacity-70">+{lane.arrivalRateEMA.toFixed(1)}</span>
                           </div>
                           <div className="flex-grow max-w-[140px] h-2.5 bg-slate-800 rounded-full overflow-hidden relative">
                              <div 
                                className={`h-full transition-all duration-1000 rounded-full ${lane.isCongested ? 'bg-red-500' : 'bg-dash-accent hover:bg-blue-400'}`}
                                style={{ width: `${(lane.predictedVehicles / lane.maxCapacity) * 100}%` }}
                              />
                           </div>
                        </div>
                      </td>
                      <td className="p-4">
                        <div className="flex flex-col items-start font-mono text-[11px]">
                          <span className="text-green-400 font-bold">+{lane.arrivalRate} IN</span>
                          <span className="text-red-400 font-bold">-{lane.outflowRate} OUT</span>
                        </div>
                      </td>
                      <td className="p-4">
                        <div className="font-mono text-sm font-medium text-slate-300">
                          {lane.waitingTime} <span className="text-[9px] opacity-40 font-bold">TICKS</span>
                        </div>
                      </td>
                      <td className="p-4">
                        <span className={`font-mono text-sm font-black ${selectedNode.selectedSignal === lane.direction ? 'text-dash-accent' : 'text-slate-500'}`}>
                          {lane.priorityScore.toFixed(1)}
                        </span>
                      </td>
                      <td className="p-4 text-center">
                         <button 
                           onClick={() => toggleEmergency(lane.direction)}
                           className={`p-2.5 rounded-xl transition-all active:scale-90 shadow-lg
                             ${selectedNode.emergencyDirection === lane.direction 
                               ? 'bg-red-500 text-white shadow-red-500/40 ring-4 ring-red-500/20' 
                               : 'bg-slate-800 text-slate-400 hover:bg-slate-700 hover:text-white'}
                           `}
                         >
                           <Siren size={18} />
                         </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Bottom Grid */}
            <div className="grid grid-cols-[1fr_240px] gap-6">
               <div className="glass-card bg-viz-bg relative flex items-center justify-center p-8 overflow-hidden group">
                  <div className="absolute inset-0 opacity-5 grid-pattern group-hover:opacity-10 transition-opacity" />
                  
                  {/* Visual Roads */}
                  <div className="absolute left-1/2 -translate-x-1/2 w-16 h-full bg-slate-900/50 flex flex-col justify-between py-8">
                    <div className="w-1 h-8 bg-slate-700 mx-auto rounded-full" />
                    <div className="w-1 h-8 bg-slate-700 mx-auto rounded-full" />
                  </div>
                  <div className="absolute top-1/2 -translate-y-1/2 w-full h-16 bg-slate-900/50 flex justify-between px-8">
                    <div className="h-1 w-8 bg-slate-700 my-auto rounded-full" />
                    <div className="h-1 w-8 bg-slate-700 my-auto rounded-full" />
                  </div>

                  <div className="relative z-10 grid grid-cols-2 gap-12">
                    {['North', 'South', 'West', 'East'].map(dir => {
                      const isActive = selectedNode.selectedSignal === dir;
                      return (
                        <div key={dir} className="flex flex-col items-center gap-3">
                          <div className={`w-14 h-14 flex items-center justify-center rounded-2xl border-2 transition-all duration-500 shadow-2xl
                            ${isActive 
                              ? 'bg-green-500 border-green-400 text-white scale-110 shadow-green-500/30' 
                              : 'bg-slate-900/80 border-slate-700 text-slate-600 opacity-40'}
                          `}>
                            {dir === 'North' && <ArrowUp size={24} />}
                            {dir === 'South' && <ArrowDown size={24} />}
                            {dir === 'West' && <ArrowLeft size={24} />}
                            {dir === 'East' && <ArrowRight size={24} />}
                          </div>
                          <div className="font-mono text-xs font-black text-white bg-slate-900 px-2 py-0.5 rounded border border-slate-700 shadow-xl">
                            {selectedNode.lanes[dir as Direction].vehicleCount}
                          </div>
                        </div>
                      );
                    })}
                  </div>
               </div>

               <div className="glass-card p-6 flex flex-col justify-between bg-slate-900/40">
                  <div className="space-y-4">
                    <div className="flex items-center gap-2 text-dash-accent">
                      <GitBranch size={16} />
                      <p className="font-bold text-[10px] uppercase tracking-widest font-mono">Architecture</p>
                    </div>
                    <ul className="space-y-3">
                      {[
                        { label: 'Atomic Mesh', icon: <Activity size={10} /> },
                        { label: 'Backpressure', icon: <Timer size={10} /> },
                        { label: 'Priority Logic', icon: <GitBranch size={10} /> }
                      ].map(item => (
                        <li key={item.label} className="flex items-center gap-3 text-slate-400 group">
                           <div className="w-5 h-5 rounded-lg bg-slate-800 flex items-center justify-center text-[8px] group-hover:bg-dash-accent group-hover:text-white transition-colors">
                            {item.icon}
                           </div>
                           <span className="text-[10px] font-bold uppercase tracking-wide">{item.label}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div className="pt-4 border-t border-slate-700/50">
                    <p className="text-[9px] font-mono text-slate-500 italic leading-relaxed">
                      Sync Cycle: Synchronous Commit Phase Active
                    </p>
                  </div>
               </div>
            </div>

          </div>
        </div>
      </main>

    </div>
  );
}
