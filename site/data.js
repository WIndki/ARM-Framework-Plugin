"use strict";

// All numbers and terminology strictly transcribed from the paper LaTeX sources.
window.ARM_DATA = {
  comparisonMatrix: [
    { system: "MemGPT", decoupling: false, provenance: false, freshness: true, trainingFree: true, category: "Coupled" },
    { system: "A-MEM", decoupling: false, provenance: false, freshness: false, trainingFree: true, category: "Coupled" },
    { system: "Mem0", decoupling: false, provenance: false, freshness: false, trainingFree: true, category: "Coupled" },
    { system: "Zep", decoupling: false, provenance: true, freshness: true, trainingFree: true, category: "Coupled" },
    { system: "LightMem", decoupling: false, provenance: false, freshness: true, trainingFree: true, category: "Coupled" },
    { system: "Memobase", decoupling: true, provenance: false, freshness: true, trainingFree: true, category: "Decoupled" },
    { system: "CoMem", decoupling: true, provenance: false, freshness: true, trainingFree: false, category: "Decoupled" },
    { system: "ARM (Ours)", decoupling: true, provenance: true, freshness: true, trainingFree: true, category: "Ours", isOurs: true }
  ],

  memoryHierarchy: [
    { layer: "Level 1", name: "Trajectory", icon: "scroll-text", content: "Observations and actions", access: "Both", rule: "Raw trajectory" },
    { layer: "Level 2", name: "Episodic Memory", icon: "history", content: "Event evidence and provenance", access: "Both", rule: "Append-only" },
    { layer: "Level 3", name: "Semantic Memory", icon: "network", content: "Fact evidence, status, and provenance", access: "Both", rule: "Status-tracked" },
    { layer: "Level 4", name: "Working Memory", icon: "brain-circuit", content: "Task history and retrieved entries", access: "Reasoner", rule: "Task-time" }
  ],

  // Stateful scenarios for the Interactive ARM Playground (paper-native IDs τ/e/s, 1-to-many prov, plain English)
  playgroundScenarios: {
    initial: {
      nextT: 5,
      nextE: 4,
      nextS: 3,
      trajectories: [
        { id: "τ1", role: "Turn 1", text: "Schedule our design syncs at 9:00 AM.", reply: "Scheduled design syncs for 9:00 AM." },
        { id: "τ2", role: "Turn 2", text: "Keep 9:00 AM for Friday standups too.", reply: "Confirmed 9:00 AM for Friday standups." },
        { id: "τ3", role: "Turn 3", text: "Actually, shift all meetings to 3:00 PM.", reply: "Updated upcoming meetings to 3:00 PM." },
        { id: "τ4", role: "Turn 4", text: "Yes, move Friday standup to 3:00 PM as well.", reply: "Moved Friday standup to 3:00 PM." }
      ],
      episodic: [
        { id: "e1", text: "Set design syncs & standups to 9:00 AM", prov: ["τ1", "τ2"] },
        { id: "e2", text: "Shifted design meetings to 3:00 PM", prov: ["τ3"] },
        { id: "e3", text: "Confirmed 3:00 PM for Friday standups", prov: ["τ4"] }
      ],
      semantic: [
        { id: "s1", key: "meeting", label: "Meeting Time", value: "9:00 AM", status: "superseded", replacedBy: "s2", provE: ["e1"] },
        { id: "s2", key: "meeting", label: "Meeting Time", value: "3:00 PM", status: "active", replaces: "s1", provE: ["e2", "e3"] }
      ],
      deltas: ["s1 [superseded]", "s2 [active]"],
      initialTrace: "s2"
    },
    eventQueue: [
      {
        kind: "new",
        key: "diet",
        trajs: [{ text: "I switched to a vegetarian diet this month.", reply: "Noted — I will prioritize vegetarian options." }],
        epText: "Adopted vegetarian diet",
        semLabel: "Dietary Rule",
        semValue: "Vegetarian"
      },
      {
        kind: "consolidate",
        key: "diet",
        trajs: [
          { text: "Book vegetarian catering for the KDD dinner.", reply: "Selected vegetarian menu for KDD dinner." },
          { text: "Skip seafood on my flight meal as well.", reply: "Updated flight meal preference to vegetarian." }
        ],
        epText: "Requested vegetarian KDD & flight meals",
        semLabel: "Dietary Rule",
        semValue: "Vegetarian (incl. travel)"
      },
      {
        kind: "new",
        key: "travel",
        trajs: [{ text: "My KDD flight departs Friday at 10:15 AM.", reply: "Recorded Friday 10:15 AM KDD departure." }],
        epText: "Booked Friday 10:15 AM KDD flight",
        semLabel: "KDD Travel",
        semValue: "Fri 10:15 AM flight"
      },
      {
        kind: "consolidate",
        key: "travel",
        trajs: [{ text: "Reserve an aisle seat for long-haul legs.", reply: "Selected aisle seat for the KDD flight." }],
        epText: "Selected aisle seat for KDD flight",
        semLabel: "KDD Travel",
        semValue: "Fri 10:15 AM · Aisle seat"
      },
      {
        kind: "new",
        key: "workspace",
        trajs: [
          { text: "Always use dark theme in code editors.", reply: "Applied dark theme preference." },
          { text: "Set terminal font size to 14px.", reply: "Set terminal font size to 14px." }
        ],
        epText: "Configured dark editor & 14px terminal",
        semLabel: "Editor Setup",
        semValue: "Dark theme · 14px font"
      }
    ],
    revisions: [
      {
        key: "diet",
        trajs: [
          { text: "I went fully vegan starting this week.", reply: "Updated dietary preference to vegan." },
          { text: "Remove dairy from KDD catering too.", reply: "Confirmed dairy-free KDD catering." }
        ],
        eps: [
          { text: "Switched diet to fully vegan", trajIdx: [0] },
          { text: "Requested dairy-free KDD catering", trajIdx: [1] }
        ],
        semLabel: "Dietary Rule",
        semValue: "Vegan (dairy-free)"
      },
      {
        key: "travel",
        trajs: [
          { text: "Rescheduled KDD flight to Saturday 2:40 PM.", reply: "Updated KDD flight to Saturday 2:40 PM." },
          { text: "Switched to a window seat for that flight.", reply: "Assigned window seat for Saturday's flight." }
        ],
        eps: [
          { text: "Moved KDD flight to Saturday 2:40 PM", trajIdx: [0] },
          { text: "Changed seat preference to window", trajIdx: [1] }
        ],
        semLabel: "KDD Travel",
        semValue: "Sat 2:40 PM · Window seat"
      },
      {
        key: "meeting",
        trajs: [
          { text: "Move weekly meetings to 4:30 PM from next week.", reply: "Shifted weekly meetings to 4:30 PM." },
          { text: "Shift Friday standup to 4:30 PM as well.", reply: "Updated Friday standup to 4:30 PM." }
        ],
        eps: [
          { text: "Shifted weekly meetings to 4:30 PM", trajIdx: [0] },
          { text: "Confirmed 4:30 PM for Friday standup", trajIdx: [1] }
        ],
        semLabel: "Meeting Time",
        semValue: "4:30 PM"
      },
      {
        key: "workspace",
        trajs: [{ text: "Switch back to light mode for daytime slides.", reply: "Switched editor preference to light theme." }],
        eps: [{ text: "Enabled light mode for daytime presentations", trajIdx: [0] }],
        semLabel: "Editor Setup",
        semValue: "Light theme · 14px font"
      }
    ],
    questionByKey: {
      meeting: "What time should upcoming meetings be scheduled?",
      diet: "What dietary rule should I apply for meals?",
      travel: "What are my KDD flight & seat details?",
      workspace: "How should my editor and terminal be configured?"
    }
  },

  locomo: {
    categories: ["Single-hop", "Multi-hop", "Temporal", "Open-domain"],
    backbones: {
      "Qwen3.5-Plus": {
        label: "Qwen3.5-Plus",
        highlights: [
          { icon: "trophy", label: "Best on 3/4 F1 & 3/4 B1" },
          { icon: "zap", label: "0.86 s/Turn · Shortest Memory-Construction Time" },
          { icon: "database", label: "4,521 Cache Tokens" }
        ],
        methods: [
          { name: "Full-Context", f1: [40.2, 28.5, 17.9, 33.4], b1: [35.6, 23.2, 13.8, 29.1], tokens: [3629, 1325, 8146], time: null },
          { name: "Raw-Trajectory", f1: [44.0, 38.2, 29.4, 30.2], b1: [37.1, 31.9, 23.8, 24.3], tokens: [13540, 2069, 4836], time: null },
          { name: "In-Context", f1: [40.3, 36.2, 42.5, 36.8], b1: [32.6, 26.7, 35.4, 25.5], tokens: [6635, 4837, 4710], time: 0.92 },
          { name: "MemGPT", f1: [28.5, 27.2, 18.1, 33.1], b1: [14.2, 12.6, 9.4, 20.1], tokens: [18412, 699, 0], time: 1.95 },
          { name: "A-MEM", f1: [42.5, 26.8, 45.7, 9.0], b1: [37.6, 17.3, 39.0, 7.9], tokens: [5651, 8434, 0], time: 1.45 },
          { name: "Mem0", f1: [45.6, 41.8, 48.2, 29.1], b1: [34.2, 30.7, 35.8, 18.6], tokens: [3512, 764, 0], time: 1.08 },
          { name: "Memobase", f1: [61.1, 48.1, 51.9, 38.5], b1: [49.1, 37.8, 44.8, 24.9], tokens: [8215, 1326, 513], time: 1.34 },
          { name: "ARM", f1: [58.2, 52.8, 52.1, 40.6], b1: [52.5, 45.4, 43.6, 32.8], tokens: [6721, 4424, 4521], time: 0.86, isOurs: true }
        ]
      },
      "Sonnet-4.5": {
        label: "Sonnet-4.5",
        highlights: [
          { icon: "trophy", label: "7/8 #1 Quality Metrics" },
          { icon: "trending-up", label: "+6.9% F1 / +17.5% B1 Multi-hop vs. Mem0" },
          { icon: "zap", label: "1.02 s/Turn · Shortest Memory-Construction Time" }
        ],
        methods: [
          { name: "Full-Context", f1: [44.8, 34.3, 26.1, 25.9], b1: [37.4, 26.8, 19.8, 15.8], tokens: [3264, 2386, 7819], time: null },
          { name: "Raw-Trajectory", f1: [46.5, 41.7, 34.1, 24.6], b1: [35.1, 33.8, 24.6, 17.8], tokens: [12564, 4954, 3726], time: null },
          { name: "In-Context", f1: [47.8, 40.9, 46.1, 28.9], b1: [38.4, 30.2, 37.1, 19.7], tokens: [7752, 5025, 3963], time: 1.09 },
          { name: "MemGPT", f1: [42.9, 35.8, 35.2, 27.1], b1: [30.8, 22.7, 25.1, 19.3], tokens: [18842, 4176, 0], time: 2.21 },
          { name: "A-MEM", f1: [54.9, 44.1, 45.1, 16.7], b1: [45.1, 31.7, 40.4, 10.3], tokens: [5126, 2168, 0], time: 1.94 },
          { name: "Mem0", f1: [51.8, 49.2, 46.3, 27.1], b1: [43.5, 36.5, 41.8, 20.7], tokens: [3284, 2676, 0], time: 1.59 },
          { name: "Memobase", f1: [57.4, 39.7, 54.4, 29.2], b1: [48.9, 32.2, 45.4, 21.1], tokens: [7938, 3894, 891], time: 1.68 },
          { name: "ARM", f1: [61.2, 52.6, 55.7, 31.1], b1: [49.7, 42.9, 44.1, 21.2], tokens: [6384, 6726, 4018], time: 1.02, isOurs: true }
        ]
      },
      "GPT-4o-mini": {
        label: "GPT-4o-mini (Appendix)",
        highlights: [
          { icon: "trending-up", label: "Mean F1 across 4 categories · ARM 35.2 / Full-Context 23.5 / Raw-Trajectory 20.0" },
          { icon: "minimize-2", label: "58.4% fewer uncached input tokens than Raw-Trajectory" },
          { icon: "info", label: "#2 Multi-hop & Open-domain (Weak Backbone)" }
        ],
        methods: [
          { name: "Full-Context", f1: [26.5, 22.6, 18.6, 26.2], b1: [20.2, 14.8, 14.7, 19.8], tokens: [3617, 530, 7894], time: null },
          { name: "Raw-Trajectory", f1: [17.7, 25.5, 9.6, 27.3], b1: [12.5, 14.6, 6.2, 15.3], tokens: [10892, 838, 3280], time: null },
          { name: "MemGPT", f1: [41.0, 26.7, 25.5, 9.2], b1: [34.3, 17.7, 19.4, 7.4], tokens: [16977, null, null], time: null },
          { name: "A-MEM", f1: [44.7, 27.0, 45.9, 12.1], b1: [37.1, 20.1, 36.7, 12.0], tokens: [2520, null, null], time: null },
          { name: "Mem0", f1: [47.7, 38.7, 48.9, 28.6], b1: [38.7, 27.1, 40.5, 21.6], tokens: [1764, null, null], time: null },
          { name: "Memobase", f1: [41.2, 19.5, 49.8, 34.2], b1: [32.7, 15.1, 41.6, 29.8], tokens: [7364, 643, 529], time: null },
          { name: "ARM", f1: [40.6, 30.6, 39.5, 30.2], b1: [30.6, 24.5, 27.5, 24.6], tokens: [4532, 724, 1920], time: null, isOurs: true }
        ]
      }
    }
  },

  streaming: [
    { name: "Full-Context", single: 80.3, multi: 62.4, temp: 53.2, open: 69.7, late: 8.9, mem: null, total: 18363.6 },
    { name: "In-Context", single: 82.0, multi: 66.2, temp: 68.2, open: 74.2, late: 10.4, mem: 20036.7, total: 36601.5 },
    { name: "A-MEM", single: 84.4, multi: 70.9, temp: 76.9, open: 59.1, late: 13.6, mem: 24716.3, total: 40124.9 },
    { name: "Mem0", single: 86.0, multi: 59.6, temp: 70.2, open: 56.1, late: 9.7, mem: 23842.6, total: 28611.4 },
    { name: "Memobase", single: 87.2, multi: 65.7, temp: 85.6, open: 57.6, late: 10.3, mem: 26934.2, total: 30878.0 },
    { name: "ARM-Sync", single: 91.6, multi: 73.7, temp: 92.3, open: 80.3, late: 11.8, mem: 19536.5, total: 41776.1, isSync: true },
    { name: "ARM", single: 92.9, multi: 72.3, temp: 91.3, open: 81.8, late: 11.9, mem: 19417.9, total: 19417.9, isOurs: true }
  ],

  contextCompetition: {
    horizons: ["H5", "H10", "H20", "H50", "H100"],
    sessions: [5, 10, 20, 50, 100],
    cumulative: {
      "Full-Context": [
        { h: "H5", acc: 79.7, reasoner: 25053, total: 25053 },
        { h: "H10", acc: 80.6, reasoner: 46328, total: 46328 },
        { h: "H20", acc: 71.6, reasoner: 98634, total: 98634 },
        { h: "H50", acc: 60.3, reasoner: 194590, total: 194590 },
        { h: "H100", acc: 48.2, reasoner: 454882, total: 454882 }
      ],
      "In-Context": [
        { h: "H5", acc: 79.2, reasoner: 74563, total: 74563 },
        { h: "H10", acc: 63.6, reasoner: 113562, total: 113562 },
        { h: "H20", acc: 54.3, reasoner: 152132, total: 152132 },
        { h: "H50", acc: 46.5, reasoner: 253242, total: 253242 },
        { h: "H100", acc: 37.8, reasoner: 495632, total: 495632 }
      ],
      "ARM": [
        { h: "H5", acc: 79.1, reasoner: 23154, total: 45053 },
        { h: "H10", acc: 78.6, reasoner: 46579, total: 125120 },
        { h: "H20", acc: 75.9, reasoner: 94648, total: 177830 },
        { h: "H50", acc: 76.6, reasoner: 137880, total: 234874 },
        { h: "H100", acc: 67.5, reasoner: 186344, total: 364556 }
      ]
    },
    fixedControl: {
      "Full-Context": [91.1, 83.3, 61.1, 55.6, 45.6],
      "In-Context": [84.4, 77.8, 75.6, 66.7, 51.1],
      "ARM": [85.6, 82.2, 78.9, 73.3, 70.0]
    }
  },

  ablation: [
    { name: "ARM", f1: [58.2, 52.8, 52.1, 40.6], b1: [52.5, 45.4, 43.6, 32.8], tokens: [6721, 4424, 4521], isOurs: true, note: "Full framework" },
    { name: "w/o Decoupling", f1: [40.3, 36.2, 42.5, 36.8], b1: [32.6, 26.7, 35.4, 25.5], tokens: [6635, 4837, 4710], note: "Coupled in-context maintenance" },
    { name: "w/o Episodic Memory", f1: [41.1, 34.7, 38.2, 30.5], b1: [39.2, 30.1, 34.0, 22.9], tokens: [6918, 2684, 5627], note: "No episodic layer" },
    { name: "w/o Semantic Memory", f1: [37.9, 26.9, 21.6, 22.4], b1: [30.3, 22.4, 17.9, 15.7], tokens: [7162, 2825, 5843], note: "−59% relative F1 on Temporal" },
    { name: "w/o Provenance Verification", f1: [51.2, 42.8, 48.4, 34.5], b1: [46.0, 39.5, 43.8, 29.3], tokens: [7746, 4287, 6321], note: "No Harness provenance verification" },
    { name: "w/o Provenance Tracking", f1: [32.0, 16.7, 24.5, 20.3], b1: [25.0, 13.1, 20.6, 13.8], tokens: [7284, 3988, 5964], note: "Largest drop on 3/4 categories" },
    { name: "w/o Delta Synchronization", f1: [49.5, 41.5, 42.7, 32.5], b1: [43.6, 37.2, 38.6, 25.4], tokens: [14520, 5206, 9124], note: ">2× input tokens (14,520)" }
  ],

  scaling: [
    { scale: "9B", label: "Qwen3.5-9B", full: { single: [9.5, 5.2], multi: [5.5, 4.9], temp: [9.2, 4.8], open: [12.2, 8.2], overall: [8.9, 5.3] }, arm: { single: [22.5, 10.1], multi: [14.5, 5.9], temp: [12.7, 6.8], open: [24.2, 10.2], overall: [19.1, 8.7] } },
    { scale: "35B", label: "Qwen3.5-35B", full: { single: [26.8, 17.3], multi: [20.0, 14.6], temp: [16.5, 13.4], open: [22.3, 16.6], overall: [23.1, 16.0] }, arm: { single: [45.5, 33.7], multi: [37.2, 26.1], temp: [34.4, 27.9], open: [28.4, 21.9], overall: [40.6, 30.4] } },
    { scale: "122B", label: "Qwen3.5-122B", full: { single: [37.1, 21.1], multi: [27.2, 17.2], temp: [31.5, 23.8], open: [26.4, 19.5], overall: [33.5, 20.9] }, arm: { single: [49.6, 34.9], multi: [43.0, 37.2], temp: [36.6, 29.3], open: [31.5, 22.1], overall: [44.6, 33.4] } },
    { scale: "397B", label: "Qwen3.5-397B", full: { single: [43.8, 29.4], multi: [29.7, 22.9], temp: [35.9, 28.7], open: [27.6, 19.1], overall: [38.6, 27.4] }, arm: { single: [55.6, 47.2], multi: [50.6, 44.5], temp: [45.1, 33.4], open: [40.6, 32.8], overall: [51.6, 42.9] } }
  ],

  longMemEvalM: {
    metrics: ["SS-P", "SS-A", "SS-U", "MS", "KU", "TR", "Overall"],
    methods: [
      { name: "Full-Context", values: [6.7, 12.5, 5.7, 8.3, 3.8, 5.3, 6.8] },
      { name: "Mem0", values: [57.0, 66.0, 50.0, 32.0, 47.0, 29.0, 41.0] },
      { name: "Naive RAG", values: [73.0, 80.0, 53.0, 41.0, 50.0, 35.0, 49.0] },
      { name: "ARM", values: [73.3, 73.2, 78.6, 47.4, 51.3, 45.1, 56.2], isOurs: true }
    ]
  },

  memoryAudit: [
    { type: "Episodic Memory", total: 500, supported: 489, supportedPct: 97.8, incorrect: 0, incorrectPct: 0.0, incomplete: 11, incompletePct: 2.2 },
    { type: "Semantic Memory", total: 500, supported: 473, supportedPct: 94.6, incorrect: 0, incorrectPct: 0.0, incomplete: 27, incompletePct: 5.4 }
  ],

  caseSteps: [
    { id: 1, badge: "01", icon: "clock", title: "Initial preference", sub: "9:00 AM recorded as active" },
    { id: 2, badge: "02", icon: "history", title: "Async episodic capture", sub: "3:00 PM update linked to source" },
    { id: 3, badge: "03", icon: "shield-check", title: "Status revision & verify", sub: "Old superseded · New active" },
    { id: 4, badge: "04", icon: "bot", title: "Provenance trace", sub: "Grounded answer: 3:00 PM" }
  ]
};
