/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/snatchers.json`.
 */
export type Snatchers = {
  address: "DksrHYcu5MKkbMowXK4XRD5ZWLgSiEBTR2rnTnS9VQry";
  metadata: {
    name: "snatchers";
    version: "0.1.0";
    spec: "0.1.0";
    description: "Snatchers game program";
  };
  instructions: [
    {
      name: "abortRoom";
      discriminator: [100, 86, 24, 122, 94, 11, 32, 84];
      accounts: [
        {
          name: "payer";
          writable: true;
          signer: true;
        },
        {
          name: "room";
          pda: {
            seeds: [
              {
                kind: "const";
                value: [114, 111, 111, 109];
              },
              {
                kind: "account";
                path: "room.id";
                account: "room";
              },
            ];
          };
        },
        {
          name: "magicProgram";
          address: "Magic11111111111111111111111111111111111111";
        },
        {
          name: "magicContext";
          writable: true;
          address: "MagicContext1111111111111111111111111111111";
        },
      ];
      args: [
        {
          name: "playerMask";
          type: "u8";
        },
        {
          name: "baseMask";
          type: "u8";
        },
      ];
    },
    {
      name: "addBotAuthority";
      discriminator: [89, 187, 119, 186, 177, 33, 186, 191];
      accounts: [
        {
          name: "admin";
          writable: true;
          signer: true;
          relations: ["config"];
        },
        {
          name: "config";
          pda: {
            seeds: [
              {
                kind: "const";
                value: [99, 111, 110, 102, 105, 103];
              },
            ];
          };
        },
        {
          name: "botAuthority";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [98, 111, 116, 95, 97, 117, 116, 104, 111, 114, 105, 116, 121];
              },
              {
                kind: "arg";
                path: "authority";
              },
            ];
          };
        },
        {
          name: "systemProgram";
          address: "11111111111111111111111111111111";
        },
      ];
      args: [
        {
          name: "authority";
          type: "pubkey";
        },
      ];
    },
    {
      name: "assignBot";
      discriminator: [108, 234, 79, 67, 82, 175, 64, 12];
      accounts: [
        {
          name: "authority";
          writable: true;
          signer: true;
          relations: ["botAuthority"];
        },
        {
          name: "botAuthority";
          pda: {
            seeds: [
              {
                kind: "const";
                value: [98, 111, 116, 95, 97, 117, 116, 104, 111, 114, 105, 116, 121];
              },
              {
                kind: "account";
                path: "authority";
              },
            ];
          };
        },
        {
          name: "room";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [114, 111, 111, 109];
              },
              {
                kind: "account";
                path: "room.id";
                account: "room";
              },
            ];
          };
        },
        {
          name: "player";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [112, 108, 97, 121, 101, 114];
              },
              {
                kind: "account";
                path: "room";
              },
              {
                kind: "account";
                path: "authority";
              },
            ];
          };
        },
        {
          name: "base";
          writable: true;
        },
        {
          name: "systemProgram";
          address: "11111111111111111111111111111111";
        },
      ];
      args: [
        {
          name: "baseIdx";
          type: "u8";
        },
      ];
    },
    {
      name: "buy";
      discriminator: [102, 6, 61, 18, 1, 218, 235, 234];
      accounts: [
        {
          name: "payer";
          signer: true;
        },
        {
          name: "room";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [114, 111, 111, 109];
              },
              {
                kind: "account";
                path: "room.id";
                account: "room";
              },
            ];
          };
          relations: ["player"];
        },
        {
          name: "player";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [112, 108, 97, 121, 101, 114];
              },
              {
                kind: "account";
                path: "room";
              },
              {
                kind: "account";
                path: "player.authority";
                account: "playerState";
              },
            ];
          };
        },
        {
          name: "sessionToken";
          optional: true;
        },
      ];
      args: [
        {
          name: "beltSlot";
          type: "u8";
        },
        {
          name: "expectedCreatureId";
          type: "u64";
        },
      ];
    },
    {
      name: "buyInsurance";
      discriminator: [20, 118, 1, 239, 176, 123, 243, 50];
      accounts: [
        {
          name: "payer";
          signer: true;
        },
        {
          name: "room";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [114, 111, 111, 109];
              },
              {
                kind: "account";
                path: "room.id";
                account: "room";
              },
            ];
          };
          relations: ["player", "base"];
        },
        {
          name: "player";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [112, 108, 97, 121, 101, 114];
              },
              {
                kind: "account";
                path: "room";
              },
              {
                kind: "account";
                path: "player.authority";
                account: "playerState";
              },
            ];
          };
        },
        {
          name: "sessionToken";
          optional: true;
        },
        {
          name: "base";
          writable: true;
        },
      ];
      args: [
        {
          name: "pedestalIdx";
          type: "u8";
        },
      ];
    },
    {
      name: "cashOut";
      discriminator: [1, 110, 57, 58, 159, 157, 243, 192];
      accounts: [
        {
          name: "payer";
          docs: [
            "Pays for the NFT. It can differ from `owner`, whose guest wallet may be almost empty.",
          ];
          writable: true;
          signer: true;
        },
        {
          name: "owner";
          docs: ["The player's own wallet. Session keys can't cash out."];
          signer: true;
          relations: ["base"];
        },
        {
          name: "recipient";
        },
        {
          name: "room";
          pda: {
            seeds: [
              {
                kind: "const";
                value: [114, 111, 111, 109];
              },
              {
                kind: "account";
                path: "room.id";
                account: "room";
              },
            ];
          };
          relations: ["base"];
        },
        {
          name: "base";
          writable: true;
        },
        {
          name: "config";
          pda: {
            seeds: [
              {
                kind: "const";
                value: [99, 111, 110, 102, 105, 103];
              },
            ];
          };
        },
        {
          name: "collection";
          writable: true;
        },
        {
          name: "collectionAuthority";
          pda: {
            seeds: [
              {
                kind: "const";
                value: [
                  99,
                  111,
                  108,
                  108,
                  101,
                  99,
                  116,
                  105,
                  111,
                  110,
                  95,
                  97,
                  117,
                  116,
                  104,
                  111,
                  114,
                  105,
                  116,
                  121,
                ];
              },
            ];
          };
        },
        {
          name: "asset";
          writable: true;
        },
        {
          name: "mplCoreProgram";
          address: "CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d";
        },
        {
          name: "systemProgram";
          address: "11111111111111111111111111111111";
        },
      ];
      args: [
        {
          name: "pedestalIdx";
          type: "u8";
        },
      ];
    },
    {
      name: "crankTick";
      discriminator: [150, 187, 23, 252, 153, 201, 51, 133];
      accounts: [
        {
          name: "room";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [114, 111, 111, 109];
              },
              {
                kind: "account";
                path: "room.id";
                account: "room";
              },
            ];
          };
        },
      ];
      args: [];
    },
    {
      name: "createRoom";
      discriminator: [130, 166, 32, 2, 247, 120, 178, 53];
      accounts: [
        {
          name: "creator";
          writable: true;
          signer: true;
        },
        {
          name: "config";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [99, 111, 110, 102, 105, 103];
              },
            ];
          };
        },
        {
          name: "room";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [114, 111, 111, 109];
              },
              {
                kind: "account";
                path: "config.nextRoomId";
                account: "config";
              },
            ];
          };
        },
        {
          name: "systemProgram";
          address: "11111111111111111111111111111111";
        },
      ];
      args: [
        {
          name: "maxPlayers";
          type: "u8";
        },
        {
          name: "fillWithBots";
          type: "bool";
        },
        {
          name: "msPerSlot";
          type: "u16";
        },
      ];
    },
    {
      name: "delegateBase";
      discriminator: [71, 158, 85, 114, 1, 70, 90, 43];
      accounts: [
        {
          name: "creator";
          writable: true;
          signer: true;
          relations: ["room"];
        },
        {
          name: "room";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [114, 111, 111, 109];
              },
              {
                kind: "account";
                path: "room.id";
                account: "room";
              },
            ];
          };
        },
        {
          name: "bufferBase";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [98, 117, 102, 102, 101, 114];
              },
              {
                kind: "account";
                path: "base";
              },
            ];
            program: {
              kind: "const";
              value: [
                189,
                137,
                182,
                193,
                251,
                83,
                225,
                72,
                134,
                238,
                24,
                147,
                174,
                252,
                41,
                199,
                70,
                116,
                215,
                234,
                2,
                235,
                59,
                3,
                205,
                194,
                26,
                5,
                126,
                131,
                240,
                78,
              ];
            };
          };
        },
        {
          name: "delegationRecordBase";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [100, 101, 108, 101, 103, 97, 116, 105, 111, 110];
              },
              {
                kind: "account";
                path: "base";
              },
            ];
            program: {
              kind: "account";
              path: "delegationProgram";
            };
          };
        },
        {
          name: "delegationMetadataBase";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [
                  100,
                  101,
                  108,
                  101,
                  103,
                  97,
                  116,
                  105,
                  111,
                  110,
                  45,
                  109,
                  101,
                  116,
                  97,
                  100,
                  97,
                  116,
                  97,
                ];
              },
              {
                kind: "account";
                path: "base";
              },
            ];
            program: {
              kind: "account";
              path: "delegationProgram";
            };
          };
        },
        {
          name: "base";
          writable: true;
        },
        {
          name: "validator";
        },
        {
          name: "ownerProgram";
          address: "DksrHYcu5MKkbMowXK4XRD5ZWLgSiEBTR2rnTnS9VQry";
        },
        {
          name: "delegationProgram";
          address: "DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh";
        },
        {
          name: "systemProgram";
          address: "11111111111111111111111111111111";
        },
      ];
      args: [
        {
          name: "baseIdx";
          type: "u8";
        },
      ];
    },
    {
      name: "delegatePlayer";
      discriminator: [235, 159, 245, 102, 161, 199, 254, 89];
      accounts: [
        {
          name: "creator";
          writable: true;
          signer: true;
          relations: ["room"];
        },
        {
          name: "room";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [114, 111, 111, 109];
              },
              {
                kind: "account";
                path: "room.id";
                account: "room";
              },
            ];
          };
        },
        {
          name: "bufferPlayer";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [98, 117, 102, 102, 101, 114];
              },
              {
                kind: "account";
                path: "player";
              },
            ];
            program: {
              kind: "const";
              value: [
                189,
                137,
                182,
                193,
                251,
                83,
                225,
                72,
                134,
                238,
                24,
                147,
                174,
                252,
                41,
                199,
                70,
                116,
                215,
                234,
                2,
                235,
                59,
                3,
                205,
                194,
                26,
                5,
                126,
                131,
                240,
                78,
              ];
            };
          };
        },
        {
          name: "delegationRecordPlayer";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [100, 101, 108, 101, 103, 97, 116, 105, 111, 110];
              },
              {
                kind: "account";
                path: "player";
              },
            ];
            program: {
              kind: "account";
              path: "delegationProgram";
            };
          };
        },
        {
          name: "delegationMetadataPlayer";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [
                  100,
                  101,
                  108,
                  101,
                  103,
                  97,
                  116,
                  105,
                  111,
                  110,
                  45,
                  109,
                  101,
                  116,
                  97,
                  100,
                  97,
                  116,
                  97,
                ];
              },
              {
                kind: "account";
                path: "player";
              },
            ];
            program: {
              kind: "account";
              path: "delegationProgram";
            };
          };
        },
        {
          name: "player";
          writable: true;
        },
        {
          name: "validator";
        },
        {
          name: "ownerProgram";
          address: "DksrHYcu5MKkbMowXK4XRD5ZWLgSiEBTR2rnTnS9VQry";
        },
        {
          name: "delegationProgram";
          address: "DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh";
        },
        {
          name: "systemProgram";
          address: "11111111111111111111111111111111";
        },
      ];
      args: [
        {
          name: "baseIdx";
          type: "u8";
        },
      ];
    },
    {
      name: "delegateRoom";
      discriminator: [39, 6, 122, 70, 65, 76, 166, 26];
      accounts: [
        {
          name: "creator";
          writable: true;
          signer: true;
        },
        {
          name: "bufferRoom";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [98, 117, 102, 102, 101, 114];
              },
              {
                kind: "account";
                path: "room";
              },
            ];
            program: {
              kind: "const";
              value: [
                189,
                137,
                182,
                193,
                251,
                83,
                225,
                72,
                134,
                238,
                24,
                147,
                174,
                252,
                41,
                199,
                70,
                116,
                215,
                234,
                2,
                235,
                59,
                3,
                205,
                194,
                26,
                5,
                126,
                131,
                240,
                78,
              ];
            };
          };
        },
        {
          name: "delegationRecordRoom";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [100, 101, 108, 101, 103, 97, 116, 105, 111, 110];
              },
              {
                kind: "account";
                path: "room";
              },
            ];
            program: {
              kind: "account";
              path: "delegationProgram";
            };
          };
        },
        {
          name: "delegationMetadataRoom";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [
                  100,
                  101,
                  108,
                  101,
                  103,
                  97,
                  116,
                  105,
                  111,
                  110,
                  45,
                  109,
                  101,
                  116,
                  97,
                  100,
                  97,
                  116,
                  97,
                ];
              },
              {
                kind: "account";
                path: "room";
              },
            ];
            program: {
              kind: "account";
              path: "delegationProgram";
            };
          };
        },
        {
          name: "room";
          writable: true;
        },
        {
          name: "validator";
        },
        {
          name: "ownerProgram";
          address: "DksrHYcu5MKkbMowXK4XRD5ZWLgSiEBTR2rnTnS9VQry";
        },
        {
          name: "delegationProgram";
          address: "DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh";
        },
        {
          name: "systemProgram";
          address: "11111111111111111111111111111111";
        },
      ];
      args: [];
    },
    {
      name: "deposit";
      discriminator: [242, 35, 198, 137, 82, 225, 242, 182];
      accounts: [
        {
          name: "payer";
          writable: true;
          signer: true;
        },
        {
          name: "room";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [114, 111, 111, 109];
              },
              {
                kind: "account";
                path: "room.id";
                account: "room";
              },
            ];
          };
          relations: ["player", "base"];
        },
        {
          name: "player";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [112, 108, 97, 121, 101, 114];
              },
              {
                kind: "account";
                path: "room";
              },
              {
                kind: "account";
                path: "player.authority";
                account: "playerState";
              },
            ];
          };
        },
        {
          name: "sessionToken";
          optional: true;
        },
        {
          name: "base";
          writable: true;
        },
        {
          name: "victimPlayer";
          writable: true;
          optional: true;
        },
        {
          name: "victimBase";
          writable: true;
          optional: true;
        },
        {
          name: "magicProgram";
          address: "Magic11111111111111111111111111111111111111";
        },
        {
          name: "magicContext";
          writable: true;
          address: "MagicContext1111111111111111111111111111111";
        },
      ];
      args: [];
    },
    {
      name: "drop";
      discriminator: [91, 71, 28, 206, 130, 176, 162, 145];
      accounts: [
        {
          name: "payer";
          signer: true;
        },
        {
          name: "room";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [114, 111, 111, 109];
              },
              {
                kind: "account";
                path: "room.id";
                account: "room";
              },
            ];
          };
          relations: ["player", "base"];
        },
        {
          name: "player";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [112, 108, 97, 121, 101, 114];
              },
              {
                kind: "account";
                path: "room";
              },
              {
                kind: "account";
                path: "player.authority";
                account: "playerState";
              },
            ];
          };
        },
        {
          name: "sessionToken";
          optional: true;
        },
        {
          name: "base";
        },
        {
          name: "victimPlayer";
          writable: true;
          optional: true;
        },
        {
          name: "victimBase";
          writable: true;
          optional: true;
        },
      ];
      args: [];
    },
    {
      name: "endRound";
      discriminator: [54, 47, 1, 200, 250, 6, 144, 63];
      accounts: [
        {
          name: "payer";
          signer: true;
        },
        {
          name: "room";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [114, 111, 111, 109];
              },
              {
                kind: "account";
                path: "room.id";
                account: "room";
              },
            ];
          };
        },
      ];
      args: [];
    },
    {
      name: "finalizeRoom";
      discriminator: [138, 6, 78, 73, 213, 216, 51, 199];
      accounts: [
        {
          name: "creator";
          writable: true;
          relations: ["room"];
        },
        {
          name: "room";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [114, 111, 111, 109];
              },
              {
                kind: "account";
                path: "room.id";
                account: "room";
              },
            ];
          };
        },
      ];
      args: [];
    },
    {
      name: "grab";
      discriminator: [166, 108, 246, 251, 19, 39, 76, 111];
      accounts: [
        {
          name: "payer";
          signer: true;
        },
        {
          name: "room";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [114, 111, 111, 109];
              },
              {
                kind: "account";
                path: "room.id";
                account: "room";
              },
            ];
          };
          relations: ["player", "base"];
        },
        {
          name: "player";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [112, 108, 97, 121, 101, 114];
              },
              {
                kind: "account";
                path: "room";
              },
              {
                kind: "account";
                path: "player.authority";
                account: "playerState";
              },
            ];
          };
        },
        {
          name: "sessionToken";
          optional: true;
        },
        {
          name: "base";
          writable: true;
        },
        {
          name: "rivalPlayer";
          writable: true;
        },
        {
          name: "rivalBase";
          writable: true;
        },
      ];
      args: [
        {
          name: "baseIdx";
          type: "u8";
        },
        {
          name: "pedestalIdx";
          type: "u8";
        },
      ];
    },
    {
      name: "initConfig";
      discriminator: [23, 235, 115, 232, 168, 96, 1, 231];
      accounts: [
        {
          name: "admin";
          writable: true;
          signer: true;
        },
        {
          name: "programData";
          pda: {
            seeds: [
              {
                kind: "const";
                value: [
                  189,
                  137,
                  182,
                  193,
                  251,
                  83,
                  225,
                  72,
                  134,
                  238,
                  24,
                  147,
                  174,
                  252,
                  41,
                  199,
                  70,
                  116,
                  215,
                  234,
                  2,
                  235,
                  59,
                  3,
                  205,
                  194,
                  26,
                  5,
                  126,
                  131,
                  240,
                  78,
                ];
              },
            ];
            program: {
              kind: "const";
              value: [
                2,
                168,
                246,
                145,
                78,
                136,
                161,
                176,
                226,
                16,
                21,
                62,
                247,
                99,
                174,
                43,
                0,
                194,
                185,
                61,
                22,
                193,
                36,
                210,
                192,
                83,
                122,
                16,
                4,
                128,
                0,
                0,
              ];
            };
          };
        },
        {
          name: "config";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [99, 111, 110, 102, 105, 103];
              },
            ];
          };
        },
        {
          name: "systemProgram";
          address: "11111111111111111111111111111111";
        },
      ];
      args: [
        {
          name: "treasury";
          type: "pubkey";
        },
        {
          name: "coreCollection";
          type: "pubkey";
        },
      ];
    },
    {
      name: "joinRoom";
      discriminator: [95, 232, 188, 81, 124, 130, 78, 139];
      accounts: [
        {
          name: "authority";
          writable: true;
          signer: true;
        },
        {
          name: "room";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [114, 111, 111, 109];
              },
              {
                kind: "account";
                path: "room.id";
                account: "room";
              },
            ];
          };
        },
        {
          name: "player";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [112, 108, 97, 121, 101, 114];
              },
              {
                kind: "account";
                path: "room";
              },
              {
                kind: "account";
                path: "authority";
              },
            ];
          };
        },
        {
          name: "base";
          writable: true;
        },
        {
          name: "systemProgram";
          address: "11111111111111111111111111111111";
        },
      ];
      args: [
        {
          name: "baseIdx";
          type: "u8";
        },
      ];
    },
    {
      name: "lockDoor";
      discriminator: [30, 104, 3, 78, 192, 50, 249, 192];
      accounts: [
        {
          name: "payer";
          signer: true;
        },
        {
          name: "room";
          pda: {
            seeds: [
              {
                kind: "const";
                value: [114, 111, 111, 109];
              },
              {
                kind: "account";
                path: "room.id";
                account: "room";
              },
            ];
          };
          relations: ["player", "base"];
        },
        {
          name: "player";
          pda: {
            seeds: [
              {
                kind: "const";
                value: [112, 108, 97, 121, 101, 114];
              },
              {
                kind: "account";
                path: "room";
              },
              {
                kind: "account";
                path: "player.authority";
                account: "playerState";
              },
            ];
          };
        },
        {
          name: "sessionToken";
          optional: true;
        },
        {
          name: "base";
          writable: true;
        },
      ];
      args: [];
    },
    {
      name: "movePlayer";
      discriminator: [17, 58, 68, 221, 186, 117, 140, 231];
      accounts: [
        {
          name: "payer";
          signer: true;
        },
        {
          name: "room";
          pda: {
            seeds: [
              {
                kind: "const";
                value: [114, 111, 111, 109];
              },
              {
                kind: "account";
                path: "room.id";
                account: "room";
              },
            ];
          };
          relations: ["player"];
        },
        {
          name: "player";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [112, 108, 97, 121, 101, 114];
              },
              {
                kind: "account";
                path: "room";
              },
              {
                kind: "account";
                path: "player.authority";
                account: "playerState";
              },
            ];
          };
        },
        {
          name: "sessionToken";
          optional: true;
        },
        {
          name: "rivalBase";
          docs: ["Required when entering an occupied rival base."];
          optional: true;
        },
      ];
      args: [
        {
          name: "x";
          type: "u16";
        },
        {
          name: "y";
          type: "u16";
        },
        {
          name: "clientSequence";
          type: "u64";
        },
      ];
    },
    {
      name: "place";
      discriminator: [143, 53, 56, 40, 41, 16, 5, 75];
      accounts: [
        {
          name: "payer";
          signer: true;
        },
        {
          name: "room";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [114, 111, 111, 109];
              },
              {
                kind: "account";
                path: "room.id";
                account: "room";
              },
            ];
          };
          relations: ["player", "base"];
        },
        {
          name: "player";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [112, 108, 97, 121, 101, 114];
              },
              {
                kind: "account";
                path: "room";
              },
              {
                kind: "account";
                path: "player.authority";
                account: "playerState";
              },
            ];
          };
        },
        {
          name: "sessionToken";
          optional: true;
        },
        {
          name: "base";
          writable: true;
        },
      ];
      args: [
        {
          name: "pedestalIdx";
          type: "u8";
        },
      ];
    },
    {
      name: "processUndelegation";
      discriminator: [196, 28, 41, 206, 48, 37, 51, 167];
      accounts: [
        {
          name: "baseAccount";
          writable: true;
        },
        {
          name: "buffer";
          pda: {
            seeds: [
              {
                kind: "const";
                value: [
                  117,
                  110,
                  100,
                  101,
                  108,
                  101,
                  103,
                  97,
                  116,
                  101,
                  45,
                  98,
                  117,
                  102,
                  102,
                  101,
                  114,
                ];
              },
              {
                kind: "account";
                path: "baseAccount";
              },
            ];
            program: {
              kind: "const";
              value: [
                181,
                183,
                0,
                225,
                242,
                87,
                58,
                192,
                204,
                6,
                34,
                1,
                52,
                74,
                207,
                151,
                184,
                53,
                6,
                235,
                140,
                229,
                25,
                152,
                204,
                98,
                126,
                24,
                147,
                128,
                167,
                62,
              ];
            };
          };
        },
        {
          name: "payer";
          writable: true;
        },
        {
          name: "systemProgram";
          address: "11111111111111111111111111111111";
        },
      ];
      args: [
        {
          name: "accountSeeds";
          type: {
            vec: "bytes";
          };
        },
      ];
    },
    {
      name: "removeBotAuthority";
      discriminator: [27, 197, 27, 230, 23, 86, 186, 125];
      accounts: [
        {
          name: "admin";
          writable: true;
          signer: true;
          relations: ["config"];
        },
        {
          name: "config";
          pda: {
            seeds: [
              {
                kind: "const";
                value: [99, 111, 110, 102, 105, 103];
              },
            ];
          };
        },
        {
          name: "botAuthority";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [98, 111, 116, 95, 97, 117, 116, 104, 111, 114, 105, 116, 121];
              },
              {
                kind: "account";
                path: "botAuthority.authority";
                account: "botAuthority";
              },
            ];
          };
        },
      ];
      args: [];
    },
    {
      name: "scheduleCrank";
      discriminator: [208, 58, 243, 213, 129, 18, 68, 59];
      accounts: [
        {
          name: "creator";
          signer: true;
          relations: ["room"];
        },
        {
          name: "room";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [114, 111, 111, 109];
              },
              {
                kind: "account";
                path: "room.id";
                account: "room";
              },
            ];
          };
        },
        {
          name: "hydra";
          accounts: [
            {
              name: "crank";
              writable: true;
            },
            {
              name: "vault";
              writable: true;
              address: "MagicVau1t999999999999999999999999999999999";
            },
            {
              name: "magicProgram";
              address: "Magic11111111111111111111111111111111111111";
            },
            {
              name: "hydraProgram";
              address: "eHyd5BU8QffvHi4GnXwxrK4WpS7pM2x9UGKHBWii7mf";
            },
          ];
        },
      ];
      args: [];
    },
    {
      name: "sellToBank";
      discriminator: [190, 197, 194, 186, 69, 189, 46, 70];
      accounts: [
        {
          name: "payer";
          signer: true;
        },
        {
          name: "room";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [114, 111, 111, 109];
              },
              {
                kind: "account";
                path: "room.id";
                account: "room";
              },
            ];
          };
          relations: ["player", "base"];
        },
        {
          name: "player";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [112, 108, 97, 121, 101, 114];
              },
              {
                kind: "account";
                path: "room";
              },
              {
                kind: "account";
                path: "player.authority";
                account: "playerState";
              },
            ];
          };
        },
        {
          name: "sessionToken";
          optional: true;
        },
        {
          name: "base";
          writable: true;
        },
      ];
      args: [
        {
          name: "pedestalIdx";
          type: "u8";
        },
      ];
    },
    {
      name: "setCollection";
      discriminator: [192, 254, 206, 76, 168, 182, 59, 223];
      accounts: [
        {
          name: "admin";
          writable: true;
          signer: true;
          relations: ["config"];
        },
        {
          name: "config";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [99, 111, 110, 102, 105, 103];
              },
            ];
          };
        },
        {
          name: "collection";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [99, 111, 108, 108, 101, 99, 116, 105, 111, 110];
              },
            ];
          };
        },
        {
          name: "collectionAuthority";
          pda: {
            seeds: [
              {
                kind: "const";
                value: [
                  99,
                  111,
                  108,
                  108,
                  101,
                  99,
                  116,
                  105,
                  111,
                  110,
                  95,
                  97,
                  117,
                  116,
                  104,
                  111,
                  114,
                  105,
                  116,
                  121,
                ];
              },
            ];
          };
        },
        {
          name: "mplCoreProgram";
          address: "CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d";
        },
        {
          name: "systemProgram";
          address: "11111111111111111111111111111111";
        },
      ];
      args: [
        {
          name: "uri";
          type: "string";
        },
      ];
    },
    {
      name: "settleRound";
      discriminator: [40, 101, 18, 1, 31, 129, 52, 77];
      accounts: [
        {
          name: "payer";
          writable: true;
          signer: true;
        },
        {
          name: "room";
          pda: {
            seeds: [
              {
                kind: "const";
                value: [114, 111, 111, 109];
              },
              {
                kind: "account";
                path: "room.id";
                account: "room";
              },
            ];
          };
        },
        {
          name: "magicProgram";
          address: "Magic11111111111111111111111111111111111111";
        },
        {
          name: "magicContext";
          writable: true;
          address: "MagicContext1111111111111111111111111111111";
        },
      ];
      args: [
        {
          name: "playerMask";
          type: "u8";
        },
        {
          name: "baseMask";
          type: "u8";
        },
      ];
    },
    {
      name: "startRound";
      discriminator: [144, 144, 43, 7, 193, 42, 217, 215];
      accounts: [
        {
          name: "creator";
          signer: true;
          relations: ["room"];
        },
        {
          name: "room";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [114, 111, 111, 109];
              },
              {
                kind: "account";
                path: "room.id";
                account: "room";
              },
            ];
          };
        },
      ];
      args: [];
    },
    {
      name: "tag";
      discriminator: [62, 126, 95, 189, 228, 237, 42, 150];
      accounts: [
        {
          name: "payer";
          signer: true;
        },
        {
          name: "room";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [114, 111, 111, 109];
              },
              {
                kind: "account";
                path: "room.id";
                account: "room";
              },
            ];
          };
          relations: ["player", "base"];
        },
        {
          name: "player";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [112, 108, 97, 121, 101, 114];
              },
              {
                kind: "account";
                path: "room";
              },
              {
                kind: "account";
                path: "player.authority";
                account: "playerState";
              },
            ];
          };
        },
        {
          name: "sessionToken";
          optional: true;
        },
        {
          name: "base";
          writable: true;
        },
        {
          name: "rivalPlayer";
          writable: true;
        },
        {
          name: "rivalBase";
          writable: true;
        },
      ];
      args: [
        {
          name: "carrierBaseIdx";
          type: "u8";
        },
      ];
    },
    {
      name: "vrfCallback";
      discriminator: [248, 224, 55, 227, 56, 10, 108, 36];
      accounts: [
        {
          name: "vrfProgramIdentity";
          docs: [
            "Scoped VRF identity PDA, bound to this program. Its presence as a signer proves",
            "the callback was issued by the VRF program for this program.",
          ];
          signer: true;
          address: "hfwmJRuG82ahpStDsuzmHvo4zTWv4EVnRfJG6hKVcWh";
        },
        {
          name: "room";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [114, 111, 111, 109];
              },
              {
                kind: "account";
                path: "room.id";
                account: "room";
              },
            ];
          };
        },
      ];
      args: [
        {
          name: "randomness";
          type: {
            array: ["u8", 32];
          };
        },
      ];
    },
  ];
  accounts: [
    {
      name: "base";
      discriminator: [115, 34, 25, 56, 75, 86, 69, 229];
    },
    {
      name: "botAuthority";
      discriminator: [140, 84, 253, 120, 149, 237, 212, 28];
    },
    {
      name: "config";
      discriminator: [155, 12, 170, 224, 30, 250, 204, 130];
    },
    {
      name: "playerState";
      discriminator: [56, 3, 60, 86, 174, 16, 244, 195];
    },
    {
      name: "room";
      discriminator: [156, 199, 67, 27, 222, 23, 185, 94];
    },
  ];
  events: [
    {
      name: "creatureCashedOut";
      discriminator: [13, 212, 91, 123, 49, 146, 240, 167];
    },
    {
      name: "creatureStolen";
      discriminator: [213, 218, 183, 248, 197, 199, 2, 0];
    },
  ];
  errors: [
    {
      code: 6000;
      name: "tooFast";
      msg: "Movement exceeds the step or rolling speed limit";
    },
    {
      code: 6001;
      name: "inWall";
      msg: "Movement crosses a wall or leaves the arena";
    },
    {
      code: 6002;
      name: "doorLocked";
      msg: "The rival base door is locked";
    },
    {
      code: 6003;
      name: "notInRange";
      msg: "The target is out of range";
    },
    {
      code: 6004;
      name: "alreadyCarrying";
      msg: "The player is already carrying a creature";
    },
    {
      code: 6005;
      name: "notOwner";
      msg: "The signer is not the authorized owner";
    },
    {
      code: 6006;
      name: "stunned";
      msg: "The player is stunned";
    },
    {
      code: 6007;
      name: "noFreePedestal";
      msg: "There is no free pedestal";
    },
    {
      code: 6008;
      name: "insufficientCash";
      msg: "The player has insufficient cash";
    },
    {
      code: 6009;
      name: "invalidCapacity";
      msg: "Room capacity is outside the supported range";
    },
    {
      code: 6010;
      name: "invalidSlotDuration";
      msg: "Milliseconds per slot must be positive";
    },
    {
      code: 6011;
      name: "notInLobby";
      msg: "The room is not in the lobby";
    },
    {
      code: 6012;
      name: "roomFull";
      msg: "The room is full";
    },
    {
      code: 6013;
      name: "invalidBase";
      msg: "The base index is outside the arena";
    },
    {
      code: 6014;
      name: "baseOccupied";
      msg: "The base is already occupied";
    },
    {
      code: 6015;
      name: "alreadyJoined";
      msg: "The player has already joined this room";
    },
    {
      code: 6016;
      name: "counterOverflow";
      msg: "An account counter reached its maximum";
    },
    {
      code: 6017;
      name: "incompleteDelegation";
      msg: "Delegate every occupied player and base before delegating the room";
    },
    {
      code: 6018;
      name: "emptySeat";
      msg: "The selected base has no player";
    },
    {
      code: 6019;
      name: "invalidValidator";
      msg: "The validator must match the room's selected validator";
    },
    {
      code: 6020;
      name: "notEnoughPlayers";
      msg: "Too few players have joined the room";
    },
    {
      code: 6021;
      name: "roundNotRunning";
      msg: "The round is not running";
    },
    {
      code: 6022;
      name: "roundStillRunning";
      msg: "The round has not reached its end slot";
    },
    {
      code: 6023;
      name: "invalidRoomAccounts";
      msg: "Supply the expected room, player or base accounts";
    },
    {
      code: 6024;
      name: "staleMove";
      msg: "Movement sequence is older than or equal to the last accepted sequence";
    },
    {
      code: 6025;
      name: "slotDurationOutOfRange";
      msg: "Milliseconds per slot must be between 5 and 100 inclusive";
    },
    {
      code: 6026;
      name: "lobbyDelegationExpired";
      msg: "The lobby delegation deadline has passed";
    },
    {
      code: 6027;
      name: "lobbyAbortNotReady";
      msg: "The room is not a sealed lobby past its delegation deadline";
    },
    {
      code: 6028;
      name: "roundNotSettling";
      msg: "The round is not settling";
    },
    {
      code: 6029;
      name: "invalidSettlementBatch";
      msg: "The batch must contain at most two delegated seat accounts or the room alone";
    },
    {
      code: 6030;
      name: "settlementPending";
      msg: "The room and all delegated seat accounts must be back on the base layer";
    },
    {
      code: 6031;
      name: "botsDisabled";
      msg: "Bots are not enabled for this room";
    },
    {
      code: 6032;
      name: "invalidBotAuthority";
      msg: "The bot authority pubkey is invalid";
    },
    {
      code: 6033;
      name: "crankAlreadyScheduled";
      msg: "The room already has a Hydra crank";
    },
    {
      code: 6034;
      name: "emptyBeltSlot";
      msg: "The selected conveyor slot has no active creature";
    },
    {
      code: 6035;
      name: "notCarrying";
      msg: "The player is not carrying a creature";
    },
    {
      code: 6036;
      name: "invalidPedestal";
      msg: "The pedestal index is outside the base";
    },
    {
      code: 6037;
      name: "emptyPedestal";
      msg: "The selected pedestal has no creature";
    },
    {
      code: 6038;
      name: "depositCrossingRequired";
      msg: "Cross your own door inward while carrying this creature";
    },
    {
      code: 6039;
      name: "lockRecharging";
      msg: "The door lock is still active or recharging";
    },
    {
      code: 6040;
      name: "slotDurationMismatch";
      msg: "The room's slot duration does not match the selected validator";
    },
    {
      code: 6041;
      name: "beltFull";
      msg: "The conveyor has no free slot for the dropped creature";
    },
    {
      code: 6042;
      name: "roundNotEnded";
      msg: "The round has not ended and returned to L1 yet";
    },
    {
      code: 6043;
      name: "invalidCollection";
      msg: "The creature collection or its metadata URI is invalid";
    },
  ];
  types: [
    {
      name: "base";
      type: {
        kind: "struct";
        fields: [
          {
            name: "room";
            type: "pubkey";
          },
          {
            name: "owner";
            type: "pubkey";
          },
          {
            name: "pedestals";
            type: {
              array: [
                {
                  option: {
                    defined: {
                      name: "creatureRec";
                    };
                  };
                },
                6,
              ];
            };
          },
          {
            name: "insuredUntilSlot";
            type: {
              array: ["u64", 6];
            };
          },
          {
            name: "lockUntilSlot";
            type: "u64";
          },
          {
            name: "lockReadySlot";
            type: "u64";
          },
          {
            name: "reservedPedestals";
            docs: ["Bit per pedestal kept for its owner while a grabbed creature is carried."];
            type: "u8";
          },
          {
            name: "commitCount";
            docs: ["Commits to L1 since delegation. `deposit` stops at `MAX_SPONSORED_COMMITS`."];
            type: "u8";
          },
        ];
      };
    },
    {
      name: "beltItem";
      type: {
        kind: "struct";
        fields: [
          {
            name: "creature";
            type: {
              defined: {
                name: "creatureRec";
              };
            };
          },
          {
            name: "spawnSlot";
            type: "u64";
          },
          {
            name: "position";
            docs: ["Initial horizontal offset in pixels from the start of the belt."];
            type: "u16";
          },
          {
            name: "fromRight";
            docs: ["The item rides from right to left, toward the start of the belt."];
            type: "bool";
          },
        ];
      };
    },
    {
      name: "botAuthority";
      type: {
        kind: "struct";
        fields: [
          {
            name: "authority";
            type: "pubkey";
          },
          {
            name: "addedBy";
            type: "pubkey";
          },
          {
            name: "bump";
            type: "u8";
          },
        ];
      };
    },
    {
      name: "carried";
      type: {
        kind: "struct";
        fields: [
          {
            name: "creature";
            type: {
              defined: {
                name: "creatureRec";
              };
            };
          },
          {
            name: "fromBase";
            type: "u8";
          },
          {
            name: "fromPedestal";
            type: "u8";
          },
          {
            name: "kind";
            type: {
              defined: {
                name: "carryKind";
              };
            };
          },
        ];
      };
    },
    {
      name: "carryKind";
      type: {
        kind: "enum";
        variants: [
          {
            name: "bought";
          },
          {
            name: "stolen";
          },
        ];
      };
    },
    {
      name: "config";
      type: {
        kind: "struct";
        fields: [
          {
            name: "admin";
            type: "pubkey";
          },
          {
            name: "treasury";
            type: "pubkey";
          },
          {
            name: "coreCollection";
            type: "pubkey";
          },
          {
            name: "nextRoomId";
            type: "u64";
          },
          {
            name: "nextCreatureId";
            docs: [
              "Legacy slot retained for deployed Config accounts. Creature IDs are allocated by Room.",
            ];
            type: "u64";
          },
        ];
      };
    },
    {
      name: "creatureCashedOut";
      type: {
        kind: "struct";
        fields: [
          {
            name: "room";
            type: "pubkey";
          },
          {
            name: "creatureId";
            type: "u64";
          },
          {
            name: "owner";
            type: "pubkey";
          },
          {
            name: "recipient";
            type: "pubkey";
          },
          {
            name: "asset";
            type: "pubkey";
          },
        ];
      };
    },
    {
      name: "creatureRec";
      type: {
        kind: "struct";
        fields: [
          {
            name: "id";
            type: "u64";
          },
          {
            name: "species";
            type: "u8";
          },
          {
            name: "rarity";
            type: "u8";
          },
          {
            name: "mutation";
            type: "u8";
          },
          {
            name: "price";
            type: "u32";
          },
          {
            name: "incomeMilli";
            type: "u32";
          },
          {
            name: "originalBuyer";
            type: "pubkey";
          },
          {
            name: "stealCount";
            type: "u8";
          },
        ];
      };
    },
    {
      name: "creatureStolen";
      type: {
        kind: "struct";
        fields: [
          {
            name: "room";
            type: "pubkey";
          },
          {
            name: "creatureId";
            type: "u64";
          },
          {
            name: "fromBase";
            type: "u8";
          },
          {
            name: "toBase";
            type: "u8";
          },
          {
            name: "thief";
            type: "pubkey";
          },
          {
            name: "victim";
            type: "pubkey";
          },
          {
            name: "stealCount";
            type: "u8";
          },
          {
            name: "committed";
            docs: [
              "This transaction also commits both bases to L1. When false, the steal reaches L1 with",
              "a later commit or at settlement.",
            ];
            type: "bool";
          },
        ];
      };
    },
    {
      name: "moveSample";
      type: {
        kind: "struct";
        fields: [
          {
            name: "slot";
            type: "u64";
          },
          {
            name: "distancePx";
            type: "u16";
          },
        ];
      };
    },
    {
      name: "pendingRoll";
      type: {
        kind: "struct";
        fields: [
          {
            name: "species";
            type: "u8";
          },
          {
            name: "rarity";
            type: "u8";
          },
          {
            name: "mutation";
            type: "u8";
          },
        ];
      };
    },
    {
      name: "playerState";
      type: {
        kind: "struct";
        fields: [
          {
            name: "room";
            type: "pubkey";
          },
          {
            name: "authority";
            type: "pubkey";
          },
          {
            name: "baseIdx";
            type: "u8";
          },
          {
            name: "x";
            type: "u16";
          },
          {
            name: "y";
            type: "u16";
          },
          {
            name: "lastMoveSlot";
            type: "u64";
          },
          {
            name: "movesInWindow";
            type: "u8";
          },
          {
            name: "carrying";
            type: {
              option: {
                defined: {
                  name: "carried";
                };
              };
            };
          },
          {
            name: "cash";
            type: "u64";
          },
          {
            name: "stunnedUntilSlot";
            type: "u64";
          },
          {
            name: "isBot";
            type: "bool";
          },
          {
            name: "lastMoveSequence";
            type: "u64";
          },
          {
            name: "moveHistory";
            type: {
              array: [
                {
                  defined: {
                    name: "moveSample";
                  };
                },
                12,
              ];
            };
          },
          {
            name: "depositCrossingCreatureId";
            docs: [
              "One-use inward door crossing for this creature ID. Clear when the carry changes,",
              "when the player exits the base, or when deposit consumes it.",
            ];
            type: {
              option: "u64";
            };
          },
        ];
      };
    },
    {
      name: "room";
      type: {
        kind: "struct";
        fields: [
          {
            name: "id";
            type: "u64";
          },
          {
            name: "state";
            type: {
              defined: {
                name: "roomState";
              };
            };
          },
          {
            name: "maxPlayers";
            type: "u8";
          },
          {
            name: "players";
            type: {
              array: ["pubkey", 6];
            };
          },
          {
            name: "startSlot";
            type: "u64";
          },
          {
            name: "endSlot";
            type: "u64";
          },
          {
            name: "conveyor";
            type: {
              array: [
                {
                  option: {
                    defined: {
                      name: "beltItem";
                    };
                  };
                },
                5,
              ];
            };
          },
          {
            name: "nextSpawnSlot";
            type: "u64";
          },
          {
            name: "pendingRoll";
            type: {
              option: {
                defined: {
                  name: "pendingRoll";
                };
              };
            };
          },
          {
            name: "tick";
            type: "u64";
          },
          {
            name: "creator";
            type: "pubkey";
          },
          {
            name: "fillWithBots";
            type: "bool";
          },
          {
            name: "msPerSlot";
            type: "u16";
          },
          {
            name: "validator";
            type: "pubkey";
          },
          {
            name: "delegatedPlayers";
            type: "u8";
          },
          {
            name: "delegatedBases";
            type: "u8";
          },
          {
            name: "delegationComplete";
            docs: ["True while the room is delegated. The L1 undelegation callback clears it."];
            type: "bool";
          },
          {
            name: "nextCreatureSeq";
            type: "u32";
          },
          {
            name: "delegationDeadlineUnixTs";
            docs: ["Shared wall-clock deadline for starting the round from either chain."];
            type: "i64";
          },
          {
            name: "lastIncomeSlot";
            type: "u64";
          },
          {
            name: "incomeRemainders";
            docs: ["Fractional milli-cash carried forward per seat, with a denominator of 1000."];
            type: {
              array: ["u16", 6];
            };
          },
          {
            name: "crankScheduled";
            type: "bool";
          },
          {
            name: "vrfRequestPending";
            type: "bool";
          },
          {
            name: "vrfRequestSlot";
            docs: [
              "Slot of the outstanding VRF request. A lost request is sent again after a timeout.",
            ];
            type: "u64";
          },
        ];
      };
    },
    {
      name: "roomState";
      type: {
        kind: "enum";
        variants: [
          {
            name: "lobby";
          },
          {
            name: "running";
          },
          {
            name: "ended";
          },
          {
            name: "settled";
          },
          {
            name: "settling";
          },
        ];
      };
    },
    {
      name: "sessionTokenV2";
      type: {
        kind: "struct";
        fields: [
          {
            name: "authority";
            type: "pubkey";
          },
          {
            name: "targetProgram";
            type: "pubkey";
          },
          {
            name: "sessionSigner";
            type: "pubkey";
          },
          {
            name: "feePayer";
            type: "pubkey";
          },
          {
            name: "validUntil";
            type: "i64";
          },
        ];
      };
    },
  ];
};
