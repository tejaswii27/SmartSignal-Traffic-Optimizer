/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Direction, LaneState, Intersection, Edge } from '../types';

export const MIN_GREEN_TIME = 5; 
export const MAX_GREEN_TIME = 20; 
export const YELLOW_PHASE_TIME = 2; 
export const MAX_LANE_CAPACITY = 60;
export const STARVATION_THRESHOLD = 30; 
export const STARVATION_BOOST_CAP = 40; 
export const PASS_RATE = 4;
export const EMA_ALPHA = 0.3; // Smoothing factor: 0.3 favors recent trends without overreacting

/**
 * Predictive Priority Function with Congestion Weighting
 * priority = (0.6 * predictedVehicles) + (0.4 * waitingTime) + starvationBoost + congestionPenalty
 */
export function calculatePriority(lane: LaneState): number {
  // Starvation: gradually increases after threshold
  const starvationBoost = lane.waitingTime > STARVATION_THRESHOLD 
    ? Math.min(STARVATION_BOOST_CAP, (lane.waitingTime - STARVATION_THRESHOLD) * 2) 
    : 0;

  // Congestion Penalty: Exponentially increases as lane approaches max capacity (>80%)
  // Constants (10 and 8) are empirically scaled to provide extreme priority during near-overflow events
  const fillRatio = lane.vehicleCount / lane.maxCapacity;
  const congestionPenalty = fillRatio > 0.8 ? Math.pow((fillRatio - 0.8) * 10, 2) * 8 : 0;

  // Uses predicted vehicles (current + historical trend) for proactive clearing
  return (0.6 * lane.predictedVehicles) + (0.4 * lane.waitingTime) + starvationBoost + congestionPenalty;
}

export function calculateGreenTime(vehicleCount: number): number {
  return Math.max(MIN_GREEN_TIME, Math.min(MAX_GREEN_TIME, MIN_GREEN_TIME + Math.floor(vehicleCount / 4)));
}

export function createInitialIntersection(id: string, name: string, x: number, y: number): Intersection {
  const directions: Direction[] = ['North', 'South', 'East', 'West'];
  const lanes: any = {};
  
  directions.forEach(d => {
    lanes[d] = {
      direction: d,
      vehicleCount: Math.floor(Math.random() * 12),
      previousCount: 0,
      arrivalRate: 0,
      outflowRate: 0,
      arrivalRateEMA: 0,
      predictedVehicles: 0,
      waitingTime: 0,
      priorityScore: 0,
      maxCapacity: MAX_LANE_CAPACITY,
      isCongested: false
    };
  });

  return {
    id,
    name,
    lanes,
    selectedSignal: 'North',
    phase: 'green',
    phaseTimer: 0,
    minGreenTimer: 0,
    totalVehiclesCleared: 0,
    emergencyDirection: null,
    pos: { x, y }
  };
}

export function selectGreenSignal(intersection: Intersection): Direction {
  if (intersection.emergencyDirection) return intersection.emergencyDirection;

  const laneList = Object.values(intersection.lanes) as LaneState[];
  const totalVehicles = laneList.reduce((sum, l) => sum + l.vehicleCount, 0);

  // Fallback: If intersection is idle, use Round Robin every 10 ticks
  if (totalVehicles === 0) {
    const directions: Direction[] = ['North', 'East', 'South', 'West'];
    const currentIndex = directions.indexOf(intersection.selectedSignal || 'North');
    // Change every 10 steps if locked at 0
    if (intersection.phaseTimer >= 10) {
       return directions[(currentIndex + 1) % 4];
    }
    return intersection.selectedSignal || 'North';
  }

  let maxPriority = -1;
  let selected: Direction = intersection.selectedSignal || 'North';

  laneList.forEach(lane => {
    const priority = calculatePriority(lane);
    if (priority > maxPriority) {
      maxPriority = priority;
      selected = lane.direction;
    }
  });

  return selected;
}

export function getInitialGraph() {
  const nodes: Intersection[] = [
    createInitialIntersection('a', 'Core Hub', 300, 250),
    createInitialIntersection('b', 'North Sector', 300, 100),
    createInitialIntersection('c', 'South Sector', 300, 400),
    createInitialIntersection('d', 'West Terminal', 100, 250),
    createInitialIntersection('e', 'East Gateway', 500, 250),
    createInitialIntersection('f', 'North-West Link', 100, 100),
    createInitialIntersection('g', 'North-East Link', 500, 100),
    createInitialIntersection('h', 'South-West Link', 100, 400),
  ];

  const edges: Edge[] = [
    // Center Hub Connections
    { fromUid: 'a', toUid: 'b', fromDir: 'North', toDir: 'South' },
    { fromUid: 'b', toUid: 'a', fromDir: 'South', toDir: 'North' },
    { fromUid: 'a', toUid: 'c', fromDir: 'South', toDir: 'North' },
    { fromUid: 'c', toUid: 'a', fromDir: 'North', toDir: 'South' },
    { fromUid: 'a', toUid: 'd', fromDir: 'West', toDir: 'East' },
    { fromUid: 'd', toUid: 'a', fromDir: 'East', toDir: 'West' },
    { fromUid: 'a', toUid: 'e', fromDir: 'East', toDir: 'West' },
    { fromUid: 'e', toUid: 'a', fromDir: 'West', toDir: 'East' },

    // Peripheral Connections
    { fromUid: 'b', toUid: 'f', fromDir: 'West', toDir: 'East' },
    { fromUid: 'f', toUid: 'b', fromDir: 'East', toDir: 'West' },
    { fromUid: 'b', toUid: 'g', fromDir: 'East', toDir: 'West' },
    { fromUid: 'g', toUid: 'b', fromDir: 'West', toDir: 'East' },
    { fromUid: 'd', toUid: 'f', fromDir: 'North', toDir: 'South' },
    { fromUid: 'f', toUid: 'd', fromDir: 'South', toDir: 'North' },
    { fromUid: 'd', toUid: 'h', fromDir: 'South', toDir: 'North' },
    { fromUid: 'h', toUid: 'd', fromDir: 'North', toDir: 'South' },
    { fromUid: 'c', toUid: 'h', fromDir: 'West', toDir: 'East' },
    { fromUid: 'h', toUid: 'c', fromDir: 'East', toDir: 'West' },
    { fromUid: 'e', toUid: 'g', fromDir: 'North', toDir: 'South' },
    { fromUid: 'g', toUid: 'e', fromDir: 'South', toDir: 'North' },
  ];

  return { nodes, edges };
}
