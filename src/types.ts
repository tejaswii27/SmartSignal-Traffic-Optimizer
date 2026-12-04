/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type Direction = 'North' | 'South' | 'East' | 'West';

export type SignalPhase = 'green' | 'yellow' | 'red';

export interface LaneState {
  direction: Direction;
  vehicleCount: number;
  previousCount: number;
  arrivalRate: number; // Cumulative inflow this tick
  outflowRate: number; // Cumulative outflow this tick
  arrivalRateEMA: number; 
  predictedVehicles: number; 
  waitingTime: number;
  priorityScore: number;
  maxCapacity: number;
  isCongested: boolean; // Flag for priority boost > 80% capacity
}

export interface Intersection {
  id: string;
  name: string;
  lanes: Record<Direction, LaneState>;
  selectedSignal: Direction | null;
  phase: SignalPhase;
  phaseTimer: number; // Tracks how long a signal has been in its current phase
  minGreenTimer: number; // Tracks minimum green duration
  totalVehiclesCleared: number;
  emergencyDirection: Direction | null;
  pos: { x: number; y: number }; 
}

export interface Edge {
  fromUid: string;
  toUid: string;
  fromDir: Direction;
  toDir: Direction;
}

export interface SimulationStep {
  time: string;
  // Map of Node ID -> Direction Data
  nodeData: Record<string, Record<Direction, { vehicleCount: number; arrivalRate: number }>>;
}
