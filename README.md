# SmartSignal — Adaptive Multi-Intersection Traffic Optimization System

SmartSignal is a real-time, graph-based traffic signal optimization simulation built with **React**, **TypeScript**, and **Tailwind CSS**. Unlike static fixed-timer signals, SmartSignal models an interconnected 8-intersection city mesh (20 directed road segments) and dynamically allocates green phases using predictive load scoring, starvation prevention, backpressure flow control, and instant emergency vehicle preemption.

---

## Key Features

- **8-Node Directed Traffic Mesh**: Models a central hub connected to 7 surrounding sectors across 20 bidirectional road edges (`MAX_LANE_CAPACITY = 60` vehicles per lane).
- **Predictive Priority Scoring**: Combines Exponential Moving Average (`EMA_ALPHA = 0.3`) inflow smoothing, waiting-time fairness, starvation boosts, and quadratic congestion penalties to prevent gridlock before lanes overflow.
- **3-Phase Synchronous Tick Engine**:
  1. **Projection & Transition**: Evaluates optimal signal direction while enforcing minimum green (`5` ticks), maximum green (`20` ticks), and yellow clearance (`2` ticks) timers.
  2. **Edge Negotiation & Backpressure**: Calculates inter-node vehicle transfers and automatically throttles upstream inflow when downstream lanes approach full capacity.
  3. **Commit & Telemetry**: Updates lane metrics, congestion flags (`>80%` capacity), and real-time mesh diagnostics.
- **Emergency Vehicle Override**: One-click siren preemption per quadrant that immediately clears conflicting traffic and prioritizes the emergency corridor.
- **Interactive Mesh Visualization**: Live SVG network graph with animated flow particles, traffic intensity heatmaps, adjustable simulation tick speed, and per-intersection quadrant analytics.

---

## Priority Scoring Model

Each lane (`North`, `South`, `East`, `West`) is scored every tick using:

$$\text{Priority} = (0.6 \times \text{predictedVehicles}) + (0.4 \times \text{waitingTime}) + \text{starvationBoost} + \text{congestionPenalty}$$

- **Predictive Load**: $\text{predictedVehicles} = \text{vehicleCount} + \text{arrivalRateEMA}$
- **Starvation Prevention**: Adds $+2$ priority per tick after `30` ticks of waiting (capped at $+40$) so low-traffic side streets never starve.
- **Congestion Penalty**: Applies an exponential penalty $(( \text{fillRatio} - 0.8 ) \times 10)^2 \times 8$ once a lane exceeds $80\%$ capacity.

---

## Tech Stack

- **Frontend & Simulation Engine**: React 19, TypeScript, Vite
- **Styling & Animations**: Tailwind CSS, Motion (`motion/react`), Lucide Icons

---

## Getting Started

1. **Install dependencies**:
   ```bash
   npm install