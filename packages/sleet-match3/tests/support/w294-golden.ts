/**
 * W-294 新内核自有金值向量（固定 seed 12345 × 6x6/gemTypes=4/target=12000/maxMoves=25/maxShuffles=2/两覆盖物
 * × 贪心 computeHint 脚本）。由新内核（shared createRandom 位流）生成后冻结；
 * 不含旧仓 PRNG 位流，禁止与三物理/旧仓 checksum 混比。
 */
export const GOLDEN_MATCH3_VECTOR = {
  "steps": [
    {
      "board": [
        [
          4,
          2,
          2,
          4,
          3,
          2
        ],
        [
          1,
          4,
          4,
          2,
          4,
          4
        ],
        [
          4,
          3,
          1,
          2,
          2,
          4
        ],
        [
          4,
          3,
          4,
          4,
          3,
          2
        ],
        [
          1,
          2,
          1,
          4,
          1,
          2
        ],
        [
          1,
          3,
          4,
          2,
          1,
          1
        ]
      ],
      "score": 0,
      "moves": 0,
      "shufflesUsed": 0,
      "rngState": 3343437986,
      "phase": "playing"
    },
    {
      "board": [
        [
          3,
          2,
          4,
          3,
          1,
          3
        ],
        [
          4,
          4,
          2,
          4,
          3,
          2
        ],
        [
          1,
          3,
          4,
          3,
          2,
          4
        ],
        [
          4,
          4,
          1,
          2,
          3,
          2
        ],
        [
          1,
          2,
          3,
          4,
          1,
          2
        ],
        [
          1,
          3,
          4,
          2,
          1,
          1
        ]
      ],
      "score": 2540,
      "moves": 1,
      "shufflesUsed": 0,
      "rngState": 3151614395,
      "phase": "playing"
    },
    {
      "board": [
        [
          1,
          1,
          2,
          3,
          1,
          3
        ],
        [
          3,
          2,
          4,
          2,
          3,
          2
        ],
        [
          1,
          3,
          1,
          3,
          2,
          4
        ],
        [
          4,
          4,
          1,
          2,
          3,
          2
        ],
        [
          1,
          2,
          3,
          4,
          1,
          2
        ],
        [
          1,
          3,
          4,
          2,
          1,
          1
        ]
      ],
      "score": 3050,
      "moves": 2,
      "shufflesUsed": 0,
      "rngState": 3719508868,
      "phase": "playing"
    },
    {
      "board": [
        [
          1,
          1,
          2,
          3,
          4,
          4
        ],
        [
          3,
          2,
          4,
          1,
          1,
          3
        ],
        [
          1,
          3,
          1,
          3,
          3,
          4
        ],
        [
          4,
          4,
          1,
          3,
          1,
          2
        ],
        [
          1,
          2,
          3,
          4,
          1,
          2
        ],
        [
          1,
          3,
          4,
          2,
          2,
          1
        ]
      ],
      "score": 4440,
      "moves": 3,
      "shufflesUsed": 0,
      "rngState": 1128224991,
      "phase": "playing"
    },
    {
      "board": [
        [
          1,
          1,
          2,
          3,
          2,
          3
        ],
        [
          3,
          2,
          4,
          1,
          4,
          4
        ],
        [
          1,
          3,
          1,
          3,
          1,
          4
        ],
        [
          4,
          4,
          1,
          3,
          4,
          1
        ],
        [
          1,
          2,
          3,
          4,
          1,
          3
        ],
        [
          1,
          3,
          4,
          2,
          3,
          4
        ]
      ],
      "score": 5070,
      "moves": 4,
      "shufflesUsed": 0,
      "rngState": 432448124,
      "phase": "playing"
    },
    {
      "board": [
        [
          1,
          1,
          2,
          3,
          3,
          1
        ],
        [
          3,
          2,
          4,
          4,
          1,
          3
        ],
        [
          1,
          3,
          3,
          2,
          2,
          4
        ],
        [
          4,
          4,
          2,
          1,
          4,
          1
        ],
        [
          1,
          2,
          3,
          2,
          1,
          3
        ],
        [
          1,
          3,
          4,
          4,
          3,
          4
        ]
      ],
      "score": 9285,
      "moves": 5,
      "shufflesUsed": 0,
      "rngState": 176683336,
      "phase": "playing"
    },
    {
      "board": [
        [
          1,
          1,
          2,
          1,
          4,
          1
        ],
        [
          3,
          2,
          4,
          4,
          1,
          1
        ],
        [
          1,
          3,
          3,
          2,
          2,
          4
        ],
        [
          4,
          4,
          2,
          1,
          4,
          1
        ],
        [
          1,
          2,
          3,
          2,
          1,
          3
        ],
        [
          1,
          3,
          4,
          4,
          3,
          4
        ]
      ],
      "score": 9465,
      "moves": 6,
      "shufflesUsed": 0,
      "rngState": 1376413479,
      "phase": "playing"
    }
  ]
} as const;
