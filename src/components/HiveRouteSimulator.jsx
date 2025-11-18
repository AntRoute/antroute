import React, { useState, useEffect, useRef } from 'react';
import { Play, Pause, RotateCcw, Plus, Settings, Activity } from 'lucide-react';

// Configuration
const CONFIG = {
  GRID_SIZE: 50,
  CELL_SIZE: 12,
  AGENT_SPEED: 2,
  BEACON_PERIOD: 1000,
  COMM_RANGE: 150,
  PHEROMONE_DECAY: 0.95,
  PHEROMONE_WEIGHT: 0.3,
  OFFER_TIMEOUT: 500
};

// Utility functions
const distance = (p1, p2) => Math.sqrt((p1.x - p2.x) ** 2 + (p1.y - p2.y) ** 2);
const manhattanDist = (p1, p2) => Math.abs(p1.x - p2.x) + Math.abs(p1.y - p2.y);

// Map class
class GridMap {
  constructor(size) {
    this.size = size;
    this.blocked = new Set();
    this.zones = [];
    this.generateMap();
  }

  generateMap() {
    // Add some blocked cells (buildings)
    for (let i = 0; i < 30; i++) {
      const x = Math.floor(Math.random() * this.size);
      const y = Math.floor(Math.random() * this.size);
      this.blocked.add(`${x},${y}`);
    }
  }

  isBlocked(x, y) {
    return this.blocked.has(`${x},${y}`);
  }

  getNeighbors(pos) {
    const dirs = [[0,1], [1,0], [0,-1], [-1,0]];
    return dirs
      .map(([dx, dy]) => ({x: pos.x + dx, y: pos.y + dy}))
      .filter(p => p.x >= 0 && p.x < this.size && p.y >= 0 && p.y < this.size && !this.isBlocked(p.x, p.y));
  }
}

// A* pathfinding with pheromone
const aStar = (start, goal, map, pheromoneMap, lambda) => {
  const openSet = [{pos: start, g: 0, h: manhattanDist(start, goal), f: manhattanDist(start, goal), path: [start]}];
  const closedSet = new Set();
  
  while (openSet.length > 0) {
    openSet.sort((a, b) => a.f - b.f);
    const current = openSet.shift();
    
    if (current.pos.x === goal.x && current.pos.y === goal.y) {
      return current.path;
    }
    
    const key = `${current.pos.x},${current.pos.y}`;
    if (closedSet.has(key)) continue;
    closedSet.add(key);
    
    for (const neighbor of map.getNeighbors(current.pos)) {
      const nKey = `${neighbor.x},${neighbor.y}`;
      if (closedSet.has(nKey)) continue;
      
      const pheromone = pheromoneMap.get(nKey) || 0;
      const g = current.g + 1 - lambda * pheromone;
      const h = manhattanDist(neighbor, goal);
      const f = g + h;
      
      openSet.push({
        pos: neighbor,
        g, h, f,
        path: [...current.path, neighbor]
      });
    }
    
    if (current.path.length > 100) break; // Horizon limit
  }
  
  return [start]; // Failed
};

// Agent class
class Agent {
  constructor(id, pos, map) {
    this.id = id;
    this.pos = pos;
    this.capacity = 10;
    this.speed = CONFIG.AGENT_SPEED;
    this.energy = 100;
    this.missionQueue = [];
    this.currentPath = [];
    this.pheromoneMap = new Map();
    this.taskCount = 0;
    this.assignedRequest = null;
    this.lastBeacon = 0;
    this.map = map;
  }

  computeUtility(request, currentTime) {
    const distToPickup = distance(this.pos, request.pickup);
    const distToDropoff = distance(request.pickup, request.dropoff);
    const totalDist = distToPickup + distToDropoff;
    
    const eta = totalDist / this.speed + this.missionQueue.length * 10;
    const energyCost = totalDist * 0.5;
    const fairnessPenalty = this.taskCount * 5;
    const priorityBonus = request.priority * 10;
    
    return eta + energyCost + fairnessPenalty - priorityBonus;
  }

  submitBid(request, currentTime) {
    if (this.energy < 20) return null;
    if (request.weight > this.capacity) return null;
    
    const utility = this.computeUtility(request, currentTime);
    return {
      agentId: this.id,
      requestId: request.id,
      utility,
      timestamp: currentTime
    };
  }

  assignTask(request) {
    this.assignedRequest = request;
    this.missionQueue.push(
      { type: 'pickup', pos: request.pickup, requestId: request.id },
      { type: 'dropoff', pos: request.dropoff, requestId: request.id }
    );
    this.taskCount++;
  }

  planPath() {
    if (this.missionQueue.length === 0) {
      this.currentPath = [];
      return;
    }
    
    const target = this.missionQueue[0].pos;
    this.currentPath = aStar(
      this.pos,
      target,
      this.map,
      this.pheromoneMap,
      CONFIG.PHEROMONE_WEIGHT
    );
  }

  move() {
    if (this.currentPath.length <= 1) {
      if (this.missionQueue.length > 0) {
        this.missionQueue.shift();
        if (this.missionQueue.length === 0) {
          this.assignedRequest = null;
        }
        this.planPath();
      }
      return;
    }
    
    this.pos = this.currentPath[1];
    this.currentPath.shift();
    this.energy -= 0.1;
    
    const key = `${this.pos.x},${this.pos.y}`;
    this.pheromoneMap.set(key, (this.pheromoneMap.get(key) || 0) + 1);
  }

  beacon(currentTime) {
    this.lastBeacon = currentTime;
    this.pheromoneMap.forEach((value, key) => {
      this.pheromoneMap.set(key, value * CONFIG.PHEROMONE_DECAY);
    });
  }
}

// Main simulator component
const HiveRouteSimulator = () => {
  const [running, setRunning] = useState(false);
  const [time, setTime] = useState(0);
  const [agents, setAgents] = useState([]);
  const [requests, setRequests] = useState([]);
  const [pendingRequests, setPendingRequests] = useState([]);
  const [completedCount, setCompletedCount] = useState(0);
  const [stats, setStats] = useState({ otr: 100, avgEnergy: 0, messages: 0 });
  const mapRef = useRef(new GridMap(CONFIG.GRID_SIZE));
  const canvasRef = useRef(null);

  useEffect(() => {
    initSimulation();
  }, []);

  const initSimulation = () => {
    const map = mapRef.current;
    const newAgents = [];
    for (let i = 0; i < 5; i++) {
      let x, y;
      do {
        x = Math.floor(Math.random() * CONFIG.GRID_SIZE);
        y = Math.floor(Math.random() * CONFIG.GRID_SIZE);
      } while (map.isBlocked(x, y));
      newAgents.push(new Agent(i, {x, y}, map));
    }
    setAgents(newAgents);
    setTime(0);
    setCompletedCount(0);
  };

const addRequest = () => {
  const map = mapRef.current;
  const getRandomPos = () => {
    let x, y;
    do {
      x = Math.floor(Math.random() * CONFIG.GRID_SIZE);
      y = Math.floor(Math.random() * CONFIG.GRID_SIZE);
    } while (map.isBlocked(x, y));
    return {x, y};
  };

  const request = {
    id: Date.now() + Math.random(), // extra uniqueness
    pickup: getRandomPos(),
    dropoff: getRandomPos(),
    weight: Math.random() * 8 + 1, // 1-9
    priority: Math.random() > 0.7 ? 2 : 1,
    status: 'pending',
    createdAt: time
  };

  // Run auction IMMEDIATELY for this request
  const assigned = runAuction(request);

  if (assigned) {
    // If assigned successfully, add to active requests
    setRequests(prev => [...prev, { ...request, status: 'assigned', assignedTo: agents.find(a => a.assignedRequest?.id === request.id)?.id }]);
  } else {
    // Only keep as pending if no one could take it
    setPendingRequests(prev => [...prev, request]);
  }
};

const runAuction = (request) => {
  // Prevent double assignment
  if (agents.some(a => a.assignedRequest?.id === request.id)) {
    return false;
  }

  const bids = agents
    .map(agent => agent.submitBid(request, time))
    .filter(bid => bid !== null);

  if (bids.length === 0) {
    return false;
  }

  // Sort by lowest utility (best bid)
  bids.sort((a, b) => a.utility - b.utility);
  const winner = agents.find(a => a.id === bids[0].agentId);

  if (winner && !winner.assignedRequest) {
    winner.assignTask(request);
    winner.planPath();

    // Update messages count
    setStats(prev => ({ ...prev, messages: prev.messages + bids.length }));

    return true;
  }

  return false;
};
  useEffect(() => {
    if (!running) return;

    const interval = setInterval(() => {
      setTime(t => t + 1);
      
      // Process pending requests
      setPendingRequests(prev => {
        const remaining = [];
        prev.forEach(req => {
          if (time % 10 === 0) {
            runAuction(req);
          } else {
            remaining.push(req);
          }
        });
        return remaining;
      });

      // Move agents
      setAgents(prevAgents => {
        return prevAgents.map(agent => {
          agent.move();
          
          if (time % (CONFIG.BEACON_PERIOD / 100) === 0) {
            agent.beacon(time);
          }
          
          if (agent.currentPath.length === 0 && agent.missionQueue.length === 0) {
            agent.planPath();
          }
          
          return agent;
        });
      });

      // Update stats
      if (agents.length > 0) {
        const avgEnergy = agents.reduce((sum, a) => sum + a.energy, 0) / agents.length;
        setStats(prev => ({ ...prev, avgEnergy: avgEnergy.toFixed(1) }));
      }

      draw();
    }, 100);

    return () => clearInterval(interval);
  }, [running, time, agents, pendingRequests]);

  const draw = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    
    ctx.fillStyle = '#1a1a2e';
    ctx.fillRect(0, 0, w, h);

    // Draw blocked cells
    const map = mapRef.current;
    ctx.fillStyle = '#2a2a3e';
    for (let x = 0; x < CONFIG.GRID_SIZE; x++) {
      for (let y = 0; y < CONFIG.GRID_SIZE; y++) {
        if (map.isBlocked(x, y)) {
          ctx.fillRect(x * CONFIG.CELL_SIZE, y * CONFIG.CELL_SIZE, CONFIG.CELL_SIZE, CONFIG.CELL_SIZE);
        }
      }
    }

    // Draw pheromones
    agents.forEach(agent => {
      agent.pheromoneMap.forEach((value, key) => {
        const [x, y] = key.split(',').map(Number);
        const alpha = Math.min(value / 5, 0.4);
        ctx.fillStyle = `rgba(147, 51, 234, ${alpha})`;
        ctx.fillRect(x * CONFIG.CELL_SIZE, y * CONFIG.CELL_SIZE, CONFIG.CELL_SIZE, CONFIG.CELL_SIZE);
      });
    });

    // Draw requests
    requests.forEach(req => {
      if (req.status === 'assigned') {
        ctx.fillStyle = '#fbbf24';
        ctx.beginPath();
        ctx.arc(req.pickup.x * CONFIG.CELL_SIZE + 6, req.pickup.y * CONFIG.CELL_SIZE + 6, 4, 0, 2 * Math.PI);
        ctx.fill();
        
        ctx.fillStyle = '#10b981';
        ctx.beginPath();
        ctx.arc(req.dropoff.x * CONFIG.CELL_SIZE + 6, req.dropoff.y * CONFIG.CELL_SIZE + 6, 4, 0, 2 * Math.PI);
        ctx.fill();
      }
    });

    // Draw agents
    agents.forEach((agent, i) => {
      const colors = ['#ef4444', '#3b82f6', '#10b981', '#f59e0b', '#8b5cf6'];
      ctx.fillStyle = colors[i % colors.length];
      ctx.beginPath();
      ctx.arc(agent.pos.x * CONFIG.CELL_SIZE + 6, agent.pos.y * CONFIG.CELL_SIZE + 6, 6, 0, 2 * Math.PI);
      ctx.fill();

      // Draw path
      if (agent.currentPath.length > 1) {
        ctx.strokeStyle = colors[i % colors.length] + '40';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(agent.pos.x * CONFIG.CELL_SIZE + 6, agent.pos.y * CONFIG.CELL_SIZE + 6);
        agent.currentPath.forEach(p => {
          ctx.lineTo(p.x * CONFIG.CELL_SIZE + 6, p.y * CONFIG.CELL_SIZE + 6);
        });
        ctx.stroke();
      }
    });
  };

  useEffect(() => {
    draw();
  }, [agents, requests]);

  return (
    <div className="w-full h-screen bg-gray-900 text-white p-4">
      <div className="flex gap-4 h-full">
        <div className="flex-1 flex flex-col gap-4">
          <div className="bg-gray-800 rounded-lg p-4">
            <h1 className="text-2xl font-bold mb-2 flex items-center gap-2">
              <Activity className="w-6 h-6 text-purple-400" />
              AntRoute Simulator
            </h1>
            <p className="text-gray-400 text-sm">Decentralized multi-agent delivery system</p>
          </div>

          <div className="bg-gray-800 rounded-lg p-4 flex-1 flex items-center justify-center">
            <canvas 
              ref={canvasRef} 
              width={CONFIG.GRID_SIZE * CONFIG.CELL_SIZE}
              height={CONFIG.GRID_SIZE * CONFIG.CELL_SIZE}
              className="border border-gray-700 rounded"
            />
          </div>

          <div className="bg-gray-800 rounded-lg p-4 flex gap-2">
            <button
              onClick={() => setRunning(!running)}
              className="flex items-center gap-2 px-4 py-2 bg-purple-600 hover:bg-purple-700 rounded transition"
            >
              {running ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              {running ? 'Pause' : 'Start'}
            </button>
            <button
              onClick={initSimulation}
              className="flex items-center gap-2 px-4 py-2 bg-gray-700 hover:bg-gray-600 rounded transition"
            >
              <RotateCcw className="w-4 h-4" />
              Reset
            </button>
            <button
              onClick={addRequest}
              className="flex items-center gap-2 px-4 py-2 bg-green-600 hover:bg-green-700 rounded transition"
            >
              <Plus className="w-4 h-4" />
              Add Request
            </button>
          </div>
        </div>

        <div className="w-80 flex flex-col gap-4">
          <div className="bg-gray-800 rounded-lg p-4">
            <h2 className="text-lg font-semibold mb-3">Simulation Stats</h2>
            <div className="space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-gray-400">Time:</span>
                <span className="font-mono">{time}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-400">Agents:</span>
                <span className="font-mono">{agents.length}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-400">Active Tasks:</span>
                <span className="font-mono">{requests.length}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-400">Pending:</span>
                <span className="font-mono">{pendingRequests.length}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-400">Avg Energy:</span>
                <span className="font-mono">{stats.avgEnergy}%</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-400">Messages:</span>
                <span className="font-mono">{stats.messages}</span>
              </div>
            </div>
          </div>

          <div className="bg-gray-800 rounded-lg p-4 flex-1 overflow-auto">
            <h2 className="text-lg font-semibold mb-3">Agent Status</h2>
            <div className="space-y-3">
              {agents.map((agent, i) => (
                <div key={agent.id} className="bg-gray-700 rounded p-3 text-sm">
                  <div className="flex justify-between items-center mb-1">
                    <span className="font-semibold">Agent {agent.id}</span>
                    <span className="text-xs text-gray-400">
                      Energy: {agent.energy.toFixed(1)}%
                    </span>
                  </div>
                  <div className="text-xs text-gray-400">
                    Pos: ({agent.pos.x}, {agent.pos.y})
                  </div>
                  <div className="text-xs text-gray-400">
                    Tasks: {agent.taskCount} | Queue: {agent.missionQueue.length}
                  </div>
                  {agent.assignedRequest && (
                    <div className="text-xs text-green-400 mt-1">
                      Active: Request #{agent.assignedRequest.id}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="bg-gray-800 rounded-lg p-4">
            <h2 className="text-lg font-semibold mb-2">Legend</h2>
            <div className="space-y-1 text-xs">
              <div className="flex items-center gap-2">
                <div className="w-3 h-3 rounded-full bg-red-500"></div>
                <span>Agent (colored by ID)</span>
              </div>
              <div className="flex items-center gap-2">
                <div className="w-3 h-3 rounded-full bg-yellow-500"></div>
                <span>Pickup location</span>
              </div>
              <div className="flex items-center gap-2">
                <div className="w-3 h-3 rounded-full bg-green-500"></div>
                <span>Dropoff location</span>
              </div>
              <div className="flex items-center gap-2">
                <div className="w-3 h-3 bg-purple-500 opacity-40"></div>
                <span>Pheromone trail</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default HiveRouteSimulator;