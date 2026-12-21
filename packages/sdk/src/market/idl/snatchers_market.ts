/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/snatchers_market.json`.
 */
export type SnatchersMarket = {
  "address": "6zYuE4cn78CebrK7JYd3nuXL5oornweJQqzF8sfRD867",
  "metadata": {
    "name": "snatchersMarket",
    "version": "0.1.0",
    "spec": "0.1.0",
    "description": "Snatchers L1 Metaplex Core NFT marketplace program"
  },
  "instructions": [
    {
      "name": "buyListing",
      "discriminator": [
        115,
        149,
        42,
        108,
        44,
        49,
        140,
        153
      ],
      "accounts": [
        {
          "name": "buyer",
          "writable": true,
          "signer": true
        },
        {
          "name": "seller",
          "writable": true,
          "relations": [
            "listing"
          ]
        },
        {
          "name": "collection"
        },
        {
          "name": "asset",
          "writable": true,
          "relations": [
            "listing"
          ]
        },
        {
          "name": "listing",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  108,
                  105,
                  115,
                  116,
                  105,
                  110,
                  103
                ]
              },
              {
                "kind": "account",
                "path": "asset"
              }
            ]
          }
        },
        {
          "name": "mplCoreProgram",
          "address": "CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "expectedPriceLamports",
          "type": "u64"
        }
      ]
    },
    {
      "name": "cancelListing",
      "discriminator": [
        41,
        183,
        50,
        232,
        230,
        233,
        157,
        70
      ],
      "accounts": [
        {
          "name": "seller",
          "writable": true,
          "signer": true,
          "relations": [
            "listing"
          ]
        },
        {
          "name": "collection"
        },
        {
          "name": "asset",
          "writable": true,
          "relations": [
            "listing"
          ]
        },
        {
          "name": "listing",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  108,
                  105,
                  115,
                  116,
                  105,
                  110,
                  103
                ]
              },
              {
                "kind": "account",
                "path": "asset"
              }
            ]
          }
        },
        {
          "name": "mplCoreProgram",
          "address": "CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "list",
      "discriminator": [
        54,
        174,
        193,
        67,
        17,
        41,
        132,
        38
      ],
      "accounts": [
        {
          "name": "seller",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ],
            "program": {
              "kind": "const",
              "value": [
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
                78
              ]
            }
          }
        },
        {
          "name": "collection"
        },
        {
          "name": "asset",
          "writable": true
        },
        {
          "name": "listing",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  108,
                  105,
                  115,
                  116,
                  105,
                  110,
                  103
                ]
              },
              {
                "kind": "account",
                "path": "asset"
              }
            ]
          }
        },
        {
          "name": "mplCoreProgram",
          "address": "CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "priceLamports",
          "type": "u64"
        }
      ]
    }
  ],
  "accounts": [
    {
      "name": "listing",
      "discriminator": [
        218,
        32,
        50,
        73,
        43,
        134,
        26,
        58
      ]
    }
  ],
  "events": [
    {
      "name": "listingCancelled",
      "discriminator": [
        11,
        46,
        163,
        10,
        103,
        80,
        139,
        194
      ]
    },
    {
      "name": "listingCreated",
      "discriminator": [
        94,
        164,
        167,
        255,
        246,
        186,
        12,
        96
      ]
    },
    {
      "name": "listingSold",
      "discriminator": [
        199,
        212,
        98,
        147,
        91,
        49,
        85,
        138
      ]
    }
  ],
  "errors": [
    {
      "code": 6000,
      "name": "invalidPrice",
      "msg": "Listing price must be greater than zero"
    },
    {
      "code": 6001,
      "name": "invalidAsset",
      "msg": "Invalid Metaplex Core asset account"
    },
    {
      "code": 6002,
      "name": "invalidCollection",
      "msg": "Invalid Metaplex Core collection account"
    },
    {
      "code": 6003,
      "name": "notAssetOwner",
      "msg": "The seller does not own this asset"
    },
    {
      "code": 6004,
      "name": "assetNotInCollection",
      "msg": "The asset does not belong to the Snatchers collection"
    },
    {
      "code": 6005,
      "name": "buyerIsSeller",
      "msg": "The buyer cannot be the same as the seller"
    },
    {
      "code": 6006,
      "name": "unauthorizedSeller",
      "msg": "The signer is not the listing seller"
    },
    {
      "code": 6007,
      "name": "invalidSeller",
      "msg": "The seller account does not match the listing"
    },
    {
      "code": 6008,
      "name": "assetNotEscrowed",
      "msg": "The asset is not held in the listing escrow"
    },
    {
      "code": 6009,
      "name": "priceMismatch",
      "msg": "The listing price does not match the buyer's expected price"
    }
  ],
  "types": [
    {
      "name": "config",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "admin",
            "type": "pubkey"
          },
          {
            "name": "treasury",
            "type": "pubkey"
          },
          {
            "name": "coreCollection",
            "type": "pubkey"
          },
          {
            "name": "nextRoomId",
            "type": "u64"
          },
          {
            "name": "nextCreatureId",
            "docs": [
              "Legacy slot retained for deployed Config accounts. Creature IDs are allocated by Room."
            ],
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "listing",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "seller",
            "type": "pubkey"
          },
          {
            "name": "asset",
            "type": "pubkey"
          },
          {
            "name": "priceLamports",
            "type": "u64"
          },
          {
            "name": "createdAt",
            "type": "i64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "listingCancelled",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "listing",
            "type": "pubkey"
          },
          {
            "name": "seller",
            "type": "pubkey"
          },
          {
            "name": "asset",
            "type": "pubkey"
          },
          {
            "name": "stale",
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "listingCreated",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "listing",
            "type": "pubkey"
          },
          {
            "name": "seller",
            "type": "pubkey"
          },
          {
            "name": "asset",
            "type": "pubkey"
          },
          {
            "name": "priceLamports",
            "type": "u64"
          },
          {
            "name": "createdAt",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "listingSold",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "listing",
            "type": "pubkey"
          },
          {
            "name": "seller",
            "type": "pubkey"
          },
          {
            "name": "buyer",
            "type": "pubkey"
          },
          {
            "name": "asset",
            "type": "pubkey"
          },
          {
            "name": "priceLamports",
            "type": "u64"
          }
        ]
      }
    }
  ]
};
