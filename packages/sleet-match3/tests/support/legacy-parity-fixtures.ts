/**
 * W-294 旧仓对拍 fixtures（由旧仓 D:/Work/AIGames/games/match3/src/engine 只读生成，2026-12-31）。
 *
 * 生成方式：仓外 scratch vitest 直接 import 旧仓 engine.ts/types.ts（未修改、未入库），
 * 对固定数字盘调用 findMatches/findValidSwaps/bestSwap/matchScore/resolveBoard 后冻结。
 * 仅覆盖 **RNG-free** 规则行为（匹配、合法交换、提示收益、计分、首级消除顺序）；
 * 凡涉及补新（refill）的终局金值不与旧仓逐字节比较（旧仓手写 PRNG 与 shared createRandom 位流不同）。
 * metrics：旧仓贪心算法在 8x8/gemTypes=5/target=6000/maxMoves=30/maxShuffles=2 下 seeds 1..20 的实测分布。
 */
export const LEGACY_PARITY_FIXTURES = {
  "boards": {
    "cross": {
      "rows": [
        [
          1,
          1,
          1
        ],
        [
          2,
          1,
          3
        ],
        [
          2,
          1,
          3
        ]
      ],
      "matches": [
        {
          "type": 1,
          "cells": [
            {
              "x": 0,
              "y": 0
            },
            {
              "x": 1,
              "y": 0
            },
            {
              "x": 2,
              "y": 0
            },
            {
              "x": 1,
              "y": 1
            },
            {
              "x": 1,
              "y": 2
            }
          ],
          "isLine": false,
          "isCross": true,
          "isT": true,
          "is5": true
        }
      ],
      "validSwaps": [
        {
          "from": {
            "x": 0,
            "y": 0
          },
          "to": {
            "x": 1,
            "y": 0
          }
        },
        {
          "from": {
            "x": 0,
            "y": 0
          },
          "to": {
            "x": 0,
            "y": 1
          }
        },
        {
          "from": {
            "x": 1,
            "y": 0
          },
          "to": {
            "x": 2,
            "y": 0
          }
        },
        {
          "from": {
            "x": 1,
            "y": 0
          },
          "to": {
            "x": 1,
            "y": 1
          }
        },
        {
          "from": {
            "x": 2,
            "y": 0
          },
          "to": {
            "x": 2,
            "y": 1
          }
        },
        {
          "from": {
            "x": 0,
            "y": 1
          },
          "to": {
            "x": 1,
            "y": 1
          }
        },
        {
          "from": {
            "x": 0,
            "y": 1
          },
          "to": {
            "x": 0,
            "y": 2
          }
        },
        {
          "from": {
            "x": 1,
            "y": 1
          },
          "to": {
            "x": 2,
            "y": 1
          }
        },
        {
          "from": {
            "x": 1,
            "y": 1
          },
          "to": {
            "x": 1,
            "y": 2
          }
        },
        {
          "from": {
            "x": 2,
            "y": 1
          },
          "to": {
            "x": 2,
            "y": 2
          }
        },
        {
          "from": {
            "x": 0,
            "y": 2
          },
          "to": {
            "x": 1,
            "y": 2
          }
        },
        {
          "from": {
            "x": 1,
            "y": 2
          },
          "to": {
            "x": 2,
            "y": 2
          }
        }
      ],
      "bestSwap": {
        "from": {
          "x": 0,
          "y": 0
        },
        "to": {
          "x": 1,
          "y": 0
        },
        "gain": 510
      },
      "gained": 1050,
      "cascades": 2,
      "firstCascadeCleared": [
        {
          "x": 0,
          "y": 0
        },
        {
          "x": 1,
          "y": 0
        },
        {
          "x": 2,
          "y": 0
        },
        {
          "x": 1,
          "y": 1
        },
        {
          "x": 1,
          "y": 2
        }
      ]
    },
    "fourAndFive": {
      "rows": [
        [
          1,
          1,
          1,
          1,
          5
        ],
        [
          2,
          2,
          2,
          2,
          2
        ],
        [
          3,
          4,
          3,
          4,
          3
        ],
        [
          4,
          3,
          4,
          3,
          4
        ]
      ],
      "matches": [
        {
          "type": 1,
          "cells": [
            {
              "x": 0,
              "y": 0
            },
            {
              "x": 1,
              "y": 0
            },
            {
              "x": 2,
              "y": 0
            },
            {
              "x": 3,
              "y": 0
            }
          ],
          "isLine": true,
          "isCross": false,
          "isT": false,
          "is5": false
        },
        {
          "type": 2,
          "cells": [
            {
              "x": 0,
              "y": 1
            },
            {
              "x": 1,
              "y": 1
            },
            {
              "x": 2,
              "y": 1
            },
            {
              "x": 3,
              "y": 1
            },
            {
              "x": 4,
              "y": 1
            }
          ],
          "isLine": true,
          "isCross": false,
          "isT": false,
          "is5": true
        }
      ],
      "validSwaps": [
        {
          "from": {
            "x": 0,
            "y": 0
          },
          "to": {
            "x": 1,
            "y": 0
          }
        },
        {
          "from": {
            "x": 0,
            "y": 0
          },
          "to": {
            "x": 0,
            "y": 1
          }
        },
        {
          "from": {
            "x": 1,
            "y": 0
          },
          "to": {
            "x": 2,
            "y": 0
          }
        },
        {
          "from": {
            "x": 1,
            "y": 0
          },
          "to": {
            "x": 1,
            "y": 1
          }
        },
        {
          "from": {
            "x": 2,
            "y": 0
          },
          "to": {
            "x": 3,
            "y": 0
          }
        },
        {
          "from": {
            "x": 3,
            "y": 0
          },
          "to": {
            "x": 4,
            "y": 0
          }
        },
        {
          "from": {
            "x": 3,
            "y": 0
          },
          "to": {
            "x": 3,
            "y": 1
          }
        },
        {
          "from": {
            "x": 4,
            "y": 0
          },
          "to": {
            "x": 4,
            "y": 1
          }
        },
        {
          "from": {
            "x": 0,
            "y": 1
          },
          "to": {
            "x": 1,
            "y": 1
          }
        },
        {
          "from": {
            "x": 0,
            "y": 1
          },
          "to": {
            "x": 0,
            "y": 2
          }
        },
        {
          "from": {
            "x": 1,
            "y": 1
          },
          "to": {
            "x": 2,
            "y": 1
          }
        },
        {
          "from": {
            "x": 1,
            "y": 1
          },
          "to": {
            "x": 1,
            "y": 2
          }
        },
        {
          "from": {
            "x": 2,
            "y": 1
          },
          "to": {
            "x": 3,
            "y": 1
          }
        },
        {
          "from": {
            "x": 2,
            "y": 1
          },
          "to": {
            "x": 2,
            "y": 2
          }
        },
        {
          "from": {
            "x": 3,
            "y": 1
          },
          "to": {
            "x": 4,
            "y": 1
          }
        },
        {
          "from": {
            "x": 3,
            "y": 1
          },
          "to": {
            "x": 3,
            "y": 2
          }
        },
        {
          "from": {
            "x": 4,
            "y": 1
          },
          "to": {
            "x": 4,
            "y": 2
          }
        },
        {
          "from": {
            "x": 0,
            "y": 2
          },
          "to": {
            "x": 1,
            "y": 2
          }
        },
        {
          "from": {
            "x": 0,
            "y": 2
          },
          "to": {
            "x": 0,
            "y": 3
          }
        },
        {
          "from": {
            "x": 1,
            "y": 2
          },
          "to": {
            "x": 2,
            "y": 2
          }
        },
        {
          "from": {
            "x": 1,
            "y": 2
          },
          "to": {
            "x": 1,
            "y": 3
          }
        },
        {
          "from": {
            "x": 2,
            "y": 2
          },
          "to": {
            "x": 3,
            "y": 2
          }
        },
        {
          "from": {
            "x": 2,
            "y": 2
          },
          "to": {
            "x": 2,
            "y": 3
          }
        },
        {
          "from": {
            "x": 3,
            "y": 2
          },
          "to": {
            "x": 4,
            "y": 2
          }
        },
        {
          "from": {
            "x": 3,
            "y": 2
          },
          "to": {
            "x": 3,
            "y": 3
          }
        },
        {
          "from": {
            "x": 4,
            "y": 2
          },
          "to": {
            "x": 4,
            "y": 3
          }
        },
        {
          "from": {
            "x": 0,
            "y": 3
          },
          "to": {
            "x": 1,
            "y": 3
          }
        },
        {
          "from": {
            "x": 1,
            "y": 3
          },
          "to": {
            "x": 2,
            "y": 3
          }
        },
        {
          "from": {
            "x": 2,
            "y": 3
          },
          "to": {
            "x": 3,
            "y": 3
          }
        },
        {
          "from": {
            "x": 3,
            "y": 3
          },
          "to": {
            "x": 4,
            "y": 3
          }
        }
      ],
      "bestSwap": {
        "from": {
          "x": 1,
          "y": 2
        },
        "to": {
          "x": 1,
          "y": 3
        },
        "gain": 1170
      },
      "gained": 810,
      "cascades": 1,
      "firstCascadeCleared": [
        {
          "x": 0,
          "y": 0
        },
        {
          "x": 1,
          "y": 0
        },
        {
          "x": 2,
          "y": 0
        },
        {
          "x": 3,
          "y": 0
        },
        {
          "x": 0,
          "y": 1
        },
        {
          "x": 1,
          "y": 1
        },
        {
          "x": 2,
          "y": 1
        },
        {
          "x": 3,
          "y": 1
        },
        {
          "x": 4,
          "y": 1
        }
      ]
    },
    "stable": {
      "rows": [
        [
          1,
          2,
          1,
          2
        ],
        [
          2,
          1,
          2,
          1
        ],
        [
          1,
          2,
          1,
          2
        ],
        [
          2,
          1,
          2,
          1
        ]
      ],
      "matches": [],
      "validSwaps": [
        {
          "from": {
            "x": 1,
            "y": 0
          },
          "to": {
            "x": 1,
            "y": 1
          }
        },
        {
          "from": {
            "x": 2,
            "y": 0
          },
          "to": {
            "x": 2,
            "y": 1
          }
        },
        {
          "from": {
            "x": 0,
            "y": 1
          },
          "to": {
            "x": 1,
            "y": 1
          }
        },
        {
          "from": {
            "x": 1,
            "y": 1
          },
          "to": {
            "x": 2,
            "y": 1
          }
        },
        {
          "from": {
            "x": 1,
            "y": 1
          },
          "to": {
            "x": 1,
            "y": 2
          }
        },
        {
          "from": {
            "x": 2,
            "y": 1
          },
          "to": {
            "x": 3,
            "y": 1
          }
        },
        {
          "from": {
            "x": 2,
            "y": 1
          },
          "to": {
            "x": 2,
            "y": 2
          }
        },
        {
          "from": {
            "x": 0,
            "y": 2
          },
          "to": {
            "x": 1,
            "y": 2
          }
        },
        {
          "from": {
            "x": 1,
            "y": 2
          },
          "to": {
            "x": 2,
            "y": 2
          }
        },
        {
          "from": {
            "x": 1,
            "y": 2
          },
          "to": {
            "x": 1,
            "y": 3
          }
        },
        {
          "from": {
            "x": 2,
            "y": 2
          },
          "to": {
            "x": 3,
            "y": 2
          }
        },
        {
          "from": {
            "x": 2,
            "y": 2
          },
          "to": {
            "x": 2,
            "y": 3
          }
        }
      ],
      "bestSwap": {
        "from": {
          "x": 1,
          "y": 0
        },
        "to": {
          "x": 1,
          "y": 1
        },
        "gain": 360
      },
      "gained": 0,
      "cascades": 0,
      "firstCascadeCleared": []
    },
    "playable": {
      "rows": [
        [
          1,
          2,
          3,
          1
        ],
        [
          2,
          3,
          1,
          2
        ],
        [
          3,
          1,
          2,
          3
        ],
        [
          1,
          2,
          3,
          1
        ]
      ],
      "matches": [],
      "validSwaps": [],
      "bestSwap": null,
      "gained": 0,
      "cascades": 0,
      "firstCascadeCleared": []
    }
  },
  "scores": {
    "3x1": 180,
    "3x2": 270,
    "3x3": 360,
    "4x1": 300,
    "4x2": 450,
    "4x3": 600,
    "5x1": 510,
    "5x2": 765,
    "5x3": 1020,
    "6x1": 570,
    "6x2": 855,
    "6x3": 1140
  },
  "metrics": {
    "1": {
      "initialValidSwaps": 15,
      "status": "won",
      "score": 8550,
      "moves": 8,
      "maxCombo": 4,
      "steps": 8
    },
    "2": {
      "initialValidSwaps": 22,
      "status": "won",
      "score": 6180,
      "moves": 17,
      "maxCombo": 2,
      "steps": 17
    },
    "3": {
      "initialValidSwaps": 24,
      "status": "won",
      "score": 8955,
      "moves": 13,
      "maxCombo": 5,
      "steps": 13
    },
    "4": {
      "initialValidSwaps": 20,
      "status": "won",
      "score": 6150,
      "moves": 13,
      "maxCombo": 4,
      "steps": 13
    },
    "5": {
      "initialValidSwaps": 14,
      "status": "won",
      "score": 6060,
      "moves": 13,
      "maxCombo": 4,
      "steps": 13
    },
    "6": {
      "initialValidSwaps": 25,
      "status": "won",
      "score": 13500,
      "moves": 2,
      "maxCombo": 7,
      "steps": 2
    },
    "7": {
      "initialValidSwaps": 12,
      "status": "won",
      "score": 6030,
      "moves": 10,
      "maxCombo": 3,
      "steps": 10
    },
    "8": {
      "initialValidSwaps": 17,
      "status": "won",
      "score": 7860,
      "moves": 15,
      "maxCombo": 5,
      "steps": 15
    },
    "9": {
      "initialValidSwaps": 21,
      "status": "won",
      "score": 6720,
      "moves": 8,
      "maxCombo": 5,
      "steps": 8
    },
    "10": {
      "initialValidSwaps": 22,
      "status": "won",
      "score": 6150,
      "moves": 17,
      "maxCombo": 3,
      "steps": 17
    },
    "11": {
      "initialValidSwaps": 19,
      "status": "won",
      "score": 6930,
      "moves": 11,
      "maxCombo": 3,
      "steps": 11
    },
    "12": {
      "initialValidSwaps": 10,
      "status": "won",
      "score": 6510,
      "moves": 16,
      "maxCombo": 2,
      "steps": 16
    },
    "13": {
      "initialValidSwaps": 21,
      "status": "won",
      "score": 10095,
      "moves": 7,
      "maxCombo": 7,
      "steps": 7
    },
    "14": {
      "initialValidSwaps": 22,
      "status": "won",
      "score": 6930,
      "moves": 10,
      "maxCombo": 3,
      "steps": 10
    },
    "15": {
      "initialValidSwaps": 15,
      "status": "won",
      "score": 6015,
      "moves": 10,
      "maxCombo": 4,
      "steps": 10
    },
    "16": {
      "initialValidSwaps": 19,
      "status": "won",
      "score": 6150,
      "moves": 9,
      "maxCombo": 3,
      "steps": 9
    },
    "17": {
      "initialValidSwaps": 22,
      "status": "won",
      "score": 6315,
      "moves": 7,
      "maxCombo": 6,
      "steps": 7
    },
    "18": {
      "initialValidSwaps": 21,
      "status": "won",
      "score": 6720,
      "moves": 6,
      "maxCombo": 4,
      "steps": 6
    },
    "19": {
      "initialValidSwaps": 16,
      "status": "won",
      "score": 6075,
      "moves": 9,
      "maxCombo": 3,
      "steps": 9
    },
    "20": {
      "initialValidSwaps": 15,
      "status": "won",
      "score": 8460,
      "moves": 2,
      "maxCombo": 8,
      "steps": 2
    }
  }
} as const;
