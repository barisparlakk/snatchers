# Devnet log

One complete round on Solana devnet, played on 22 December 2026 with program upgrade #8. A guest
with a burner wallet opened room 11 and played against three bots. A script drove the same
client code the web page runs.

| | |
|---|---|
| Program | [`DksrHYcu5MKkbMowXK4XRD5ZWLgSiEBTR2rnTnS9VQry`](https://explorer.solana.com/address/DksrHYcu5MKkbMowXK4XRD5ZWLgSiEBTR2rnTnS9VQry?cluster=devnet) |
| Room | [`4Pg9jGjb1xPLywtvMn8dNPciTdCVq3QuoZvuMEPw6HJu`](https://explorer.solana.com/address/4Pg9jGjb1xPLywtvMn8dNPciTdCVq3QuoZvuMEPw6HJu?cluster=devnet) |
| Rollup | `https://devnet-eu.magicblock.app` |
| Transactions on the rollup | 8,522 succeeded, 356 failed |
| Transactions on Solana that touch the room or its bases | 26 |

Most failures are the program enforcing the rules: a tag from too far away, a creature somebody else
bought first, or a move that covers more ground than a player can run.

## On the rollup

| Instruction | Succeeded | Failed | What it does | Example |
|---|---|---|---|---|
| `MovePlayer` | 7,990 | 223 | Every step of all four players | [`4iH9fmBq…Pu7wqT`](https://explorer.solana.com/tx/4iH9fmBqFMJienTtXCprg8nvW1AGRWRCwNwPhymvt39csSWAEnNh3Xniuju2Tmv6dyDLoAAt1YsZwAJ6iRPu7wqT?cluster=custom&customUrl=https%3A%2F%2Fdevnet-eu.magicblock.app) |
| `CrankTick` | 299 | 0 | Belt, income and the bell, once a second | [`55PZ9oMY…L4SvMT`](https://explorer.solana.com/tx/55PZ9oMYL2iud6sw6NneLU6941vcZ4L9JZCz9aTuA6nhrW35GpLAfMJ7EDyAtSAuzwtxYgBKhWnyAjheT9L4SvMT?cluster=custom&customUrl=https%3A%2F%2Fdevnet-eu.magicblock.app) |
| `VrfCallback` | 98 | 0 | A verified random creature for the belt | [`en7rQjKC…wPLcPF`](https://explorer.solana.com/tx/en7rQjKC5qZqdTxfxhA4DQvCgAxLACyp7PVyRritbthbu23J4hy7MytUvYnP7sZC3uvbawsfRRtpgDdnfwPLcPF?cluster=custom&customUrl=https%3A%2F%2Fdevnet-eu.magicblock.app) |
| `Buy` | 21 | 69 | Take a creature off the belt | [`DwfZYAtz…fJuHDS`](https://explorer.solana.com/tx/DwfZYAtziC6bm3h1XFgk65iD2Xu8rzhDpgsvnACH3QEeCWSeUJo1BjkCVFRLFhioLq27qwGgMYH6qfHnjfJuHDS?cluster=custom&customUrl=https%3A%2F%2Fdevnet-eu.magicblock.app) |
| `Place` | 21 | 0 | Put a bought creature on a pedestal | [`4XR5HrTn…UAo1av`](https://explorer.solana.com/tx/4XR5HrTnQEmLWZmYCdtLYfFi2LjCDamj4KAoEa3AvQqQ3FsRpWm3GU7PJUTrdhwgHDSkeDtH9EDfPRxXWEUAo1av?cluster=custom&customUrl=https%3A%2F%2Fdevnet-eu.magicblock.app) |
| `Grab` | 30 | 5 | Take a creature from a rival | [`2HFkKAng…baHJrw`](https://explorer.solana.com/tx/2HFkKAngo2bzwJmTSgsn9rfxkf2K6J6M2yMghPbwWxWZFtSMQdvFWiBZ7JMsq1Dzrz7wHRG7xttvAPQxu7baHJrw?cluster=custom&customUrl=https%3A%2F%2Fdevnet-eu.magicblock.app) |
| `Deposit` | 21 | 8 | Carry it over the own line. This is the steal | [`31tJGo4k…gi2XD7`](https://explorer.solana.com/tx/31tJGo4ktB9kLJqHFubcciyUjByKAgwCi9NKYHGLBbYZ31c7WEpXnxeNSqyGpFuK55tGwLjzFBarcT2gFqgi2XD7?cluster=custom&customUrl=https%3A%2F%2Fdevnet-eu.magicblock.app) |
| `Tag` | 9 | 25 | Catch a thief, the creature goes back | [`5NfyWZm4…XBzxnJ`](https://explorer.solana.com/tx/5NfyWZm4WvTa5HtF4UMnyfGuCMVsrbJDS5dD5j8MHLT9WyjY35YWGGcooxKdnJrRdUMU5o5pmHUBDS1haJXBzxnJ?cluster=custom&customUrl=https%3A%2F%2Fdevnet-eu.magicblock.app) |
| `BuyInsurance` | 12 | 1 | Protect a pedestal for a while | [`2tyYFefL…bgSA2k`](https://explorer.solana.com/tx/2tyYFefL586azzDuHaMAu2RfpMexZLnLxUpYmpEkgEDC73RqApHrAjPJ6pSnmPWSsWuaSME6jGheYgfiT4bgSA2k?cluster=custom&customUrl=https%3A%2F%2Fdevnet-eu.magicblock.app) |
| `LockDoor` | 9 | 0 | Close the door for 30 s | [`5XT6wacS…PHvV5e`](https://explorer.solana.com/tx/5XT6wacSLeiqtjhd3FSyJtAvyJKf6XRiAUvbu9PBtwStbsEA2pmAW8KyqJVS2XFzEKpKquwJiufFgRtYJbPHvV5e?cluster=custom&customUrl=https%3A%2F%2Fdevnet-eu.magicblock.app) |
| `SellToBank` | 2 | 0 | Turn a creature into cash | [`5ncKk2hk…CEufJD`](https://explorer.solana.com/tx/5ncKk2hke1nEc1e6nrJfH8eV7wCaUR9pWm6rxfrG8gShY1XTCikKAvVXM7jgmzokb1wfZHtQ2WN6UB4s4fCEufJD?cluster=custom&customUrl=https%3A%2F%2Fdevnet-eu.magicblock.app) |
| `StartRound` | 1 | 0 | Start the round | [`5cUpwQtg…hZtbj1`](https://explorer.solana.com/tx/5cUpwQtgxmRbBKvsx7R3GP7v5nDCRm1wJYxxWaZghsyPo5r1YgP3pqsTu97d6hnMb8R8HDxM5cZaHjHNZ4hZtbj1?cluster=custom&customUrl=https%3A%2F%2Fdevnet-eu.magicblock.app) |
| `ScheduleCrank` | 1 | 0 | Fund and schedule the Hydra crank | [`2Huq8pxk…QFHQgy`](https://explorer.solana.com/tx/2Huq8pxkRVMsguRCGWBnUtqFTWqc1efPpzutYPKNQ5Z1ADMy98YTiycTdVGF9xh9mm3dtJE5hw8UNLWkZqQFHQgy?cluster=custom&customUrl=https%3A%2F%2Fdevnet-eu.magicblock.app) |

The other 8 are settlement and MagicBlock's own transactions.

## On Solana, in order

| Slot | What happened | Transaction |
|---|---|---|
| 535661080 | Guest creates the room and takes a seat | [`5P2bUnJr…pmHFnw`](https://explorer.solana.com/tx/5P2bUnJrWWa3Ca647yV9VL6m9P9SEKUKTBrw6QX7MjTsA2MfkuLgcdMZoZzw1bcAEq5qqMwPdpHbq3rGY7pmHFnw?cluster=devnet) |
| 535661098 | Bot takes a seat | [`5PgdL77e…mpZfdS`](https://explorer.solana.com/tx/5PgdL77er8R5VTJnbX2QsdVtaEaKSgdjyYYVZmB7eJXBkCCh8hFwsVev8APa5EsdWJNRgoFSkQ4eYKp5AompZfdS?cluster=devnet) |
| 535661098 | Bot takes a seat | [`42RK8VUo…6m964A`](https://explorer.solana.com/tx/42RK8VUoYBUHCFrxTjSpGxPZyuwrmo25f6hy7uEFRsDRNCAVoaaiRAZ5NZu4XLQ8yB19JsxKkerSssqPuw6m964A?cluster=devnet) |
| 535661100 | Bot takes a seat | [`2u4q4tZv…wU8ijs`](https://explorer.solana.com/tx/2u4q4tZvosY6cNtfcUtscmPixwja2oFXwA2rJ42sxdA6hcB28b1J5gTitHSdb62ECffVSWhnBXcp748WYBwU8ijs?cluster=devnet) |
| 535661110 | Players and bases delegated to the rollup | [`3nVULw72…wfmbGW`](https://explorer.solana.com/tx/3nVULw72VhQhpd5Ha7ddTjy87F54fT2JciK9BAymoquTK1aY2AoVC8ADkW1pfwgYRNtcq4WbAryrwdmxygwfmbGW?cluster=devnet) |
| 535661115 | Players and bases delegated to the rollup, then the room | [`65tJ7Jcb…1N6Nfb`](https://explorer.solana.com/tx/65tJ7Jcb84yn9YEHWrbVBz88eA7pmN91RFUh9ZReoDFJr1Z7wqhbtL4P6oMeCrp43kLjrDzULg5adne55i1N6Nfb?cluster=devnet) |
| 535661313 | **Steal committed:** thief's and victim's base, while the round goes on | [`3gEVWE4d…rrSpzq`](https://explorer.solana.com/tx/3gEVWE4dBCJ6i6NCvkWoqMUY44Xc9pLYob847zCF2euzSnhpncpXoNwtHp7YhL56SQ12Q1txkAkSqqKvZprrSpzq?cluster=devnet) |
| 535661472 | **Steal committed:** thief's and victim's base, while the round goes on | [`UQsmWsJb…sa1pvR`](https://explorer.solana.com/tx/UQsmWsJbQ6jpNa6zrVt9Q1fD143HanYkUQ8jrY8Qd8g1BxFyR8axWuT5djUXvdirgFMJq4iSzXiZCZH83sa1pvR?cluster=devnet) |
| 535661478 | **Steal committed:** thief's and victim's base, while the round goes on | [`4B9PmQXR…AbWx5N`](https://explorer.solana.com/tx/4B9PmQXRfyR11NbUFReufA4rbXBran2BGMGr33emqMvY7tzNVj46VERRaktscodQtdu972fau4dwHQk7UjAbWx5N?cluster=devnet) |
| 535661525 | **Steal committed:** thief's and victim's base, while the round goes on | [`ZFrkA25g…23Shtt`](https://explorer.solana.com/tx/ZFrkA25gd1xzZTtWnQMrzbiRd64APmbJWcXfpacL53qQpU2n765j7ScmiRuvLks85goJ64eGUtUZMM1zj23Shtt?cluster=devnet) |
| 535661570 | **Steal committed:** thief's and victim's base, while the round goes on | [`5oz8Fvik…GonysG`](https://explorer.solana.com/tx/5oz8Fvik4LfQZfczCiCjpY1s2XmPcv6SZSGbfgub6sHZNgH3BZRU2s61XgvzrBJeMcA4Fz88aDnc9js2fBGonysG?cluster=devnet) |
| 535661645 | **Steal committed:** thief's and victim's base, while the round goes on | [`2suNPWHE…tYx5v8`](https://explorer.solana.com/tx/2suNPWHECPrDvPKf7n5jTx1mvhyoQBbgjt7DyW3U1KJ3oo998WrgsyVymkeVQXSUL7ALhuVd568jKLLT1qtYx5v8?cluster=devnet) |
| 535661660 | **Steal committed:** thief's and victim's base, while the round goes on | [`4N6rjQU9…HbQesC`](https://explorer.solana.com/tx/4N6rjQU9xAqquqwabJEKyJn6Q8txVF9SWiNrugaEW8APQHPNWuRaeZYCku3t9pFjQ7eHcNhPBa3kYtxdFYHbQesC?cluster=devnet) |
| 535661690 | **Steal committed:** thief's and victim's base, while the round goes on | [`3CjnuDmM…paYvBA`](https://explorer.solana.com/tx/3CjnuDmMaL57dxHw7PfLtGcsbbuAn2YrDZdMBvqCcTzooXj18uWjt4YLvuWyRKcvX9Escj83pbzaT67ViBpaYvBA?cluster=devnet) |
| 535661694 | **Steal committed:** thief's and victim's base, while the round goes on | [`jhKTZ8Fp…U47uMx`](https://explorer.solana.com/tx/jhKTZ8FpL4EQGnCTwy7oMFcXLBBJipJ4CELWAdzMX3wbMR72JVwgmttfYX27ei1BGALeSng4zTKcpJhyhU47uMx?cluster=devnet) |
| 535661745 | **Steal committed:** thief's and victim's base, while the round goes on | [`4SnhLerm…ZergHy`](https://explorer.solana.com/tx/4SnhLermpPEi3mJhb9SdvFP2wVzxENM14zDCj2v5dWbLcX3SpvJ1fSgCbBTeb1znBPc11rsvdpj1AZi6aaZergHy?cluster=devnet) |
| 535661760 | **Steal committed:** thief's and victim's base, while the round goes on | [`3c9J4AHq…ze32uT`](https://explorer.solana.com/tx/3c9J4AHq4nS1qBjxPr1sNjHa73PRfeB1BUDpdRGWbQx5Z6jhCy1kdY7KeuXrGbn1sARSiRmsykxQoN5axJze32uT?cluster=devnet) |
| 535661801 | **Steal committed:** thief's and victim's base, while the round goes on | [`5jPw3muM…qMrh7Y`](https://explorer.solana.com/tx/5jPw3muMG5yzDXmpozQXBGmLH5fqVekfJATsA9KzXzD23KH7K468jtVcW4XjSe6i6UHtBTVSYsKj5TN5WKqMrh7Y?cluster=devnet) |
| 535662089 | **Steal committed:** thief's and victim's base, while the round goes on | [`5RoRr9ia…Kg3tK6`](https://explorer.solana.com/tx/5RoRr9iat5r6qRwoWEd1qkSq8wZhUBhrwNPub3p7eGSeoxPk5wShCuiow7aPWW9njvH41P8YhtKdduw7p6Kg3tK6?cluster=devnet) |
| 535662377 | Accounts returned to Solana after the bell | [`4tVjpbAX…gm9gQr`](https://explorer.solana.com/tx/4tVjpbAXgEoV7E3qkFu11GV5mFFNQM9rL4jUrVhsaxbxBmxZEjLRUc3kzN9UaxhkLcHCjuUoPYpph86uzegm9gQr?cluster=devnet) |
| 535662378 | Accounts returned to Solana after the bell | [`3pDFz2Mf…HQsrkm`](https://explorer.solana.com/tx/3pDFz2MfiFwHfiifCCrkTzTnTXnZFXW3CYG7Q3AkUhJsrgTMinpVSoyJmTMQAfkisc9ei4m63h4wJd8VbqHQsrkm?cluster=devnet) |
| 535662380 | Accounts returned to Solana after the bell | [`2YPaqBVZ…UWNxdt`](https://explorer.solana.com/tx/2YPaqBVZXBRTHb8W6zK1ykcsWiUHCAE512va88BwHgfcpDJjmaPStgBiGGXYYwDbRCy1YoSqGs466MnnSjUWNxdt?cluster=devnet) |
| 535662380 | Accounts returned to Solana after the bell | [`C2tUvp4Y…Ma4SQ8`](https://explorer.solana.com/tx/C2tUvp4YBLxGDQukjgB3GuGnckzF5ChEJ3P4XGP3mHM7JASxRbMamgp2s6aMQ82qxQJoRuQRpL2Tpi4TJMa4SQ8?cluster=devnet) |
| 535662385 | Accounts returned to Solana after the bell | [`2kERe3oP…W5yjfd`](https://explorer.solana.com/tx/2kERe3oPitrrvgJVybatxCs42TZf3UZw62iqFA7fUWFJvMExQd656DzYgHJy7MhV1nV4ZGFahe8ewewpzLW5yjfd?cluster=devnet) |
| 535662389 | Room settled | [`5RzNtKCi…tKJnmE`](https://explorer.solana.com/tx/5RzNtKCie9v5CGqQJPdreF3XbuWjHFe9B6WzDihByxZcXUKqT7dpgkhb52NWrVqZ85s32P9HNe89pheEy5tKJnmE?cluster=devnet) |
| 535662397 | Creature minted as a Metaplex Core NFT | [`3VGsuVBP…pCQ4Xd`](https://explorer.solana.com/tx/3VGsuVBPV7r2Zb5RrF6XkMaDf1jyHUHA1HGQkbTdgyYyecZKpJwnNzWUAxpYpcDgN3voutpf9Zy1dPKNgPpCQ4Xd?cluster=devnet) |

The rollup commits the first ten steals of each base right away. Later ones reach Solana when the
round settles, so this round has 21 steals and 13 commits.

## Latency

| Measured from Turkey against the EU rollup | Result |
|---|---|
| Move sent until the new position arrives, median | 94 ms |
| Move sent until the new position arrives, 95th percentile | 112 ms |
| Steal until its commit is visible on Solana | 1 to 2 s |
| Bell until the room is settled on Solana | 6 s |
| Click on "Play as guest" until the round runs | 17 s |

The move figures come from 176 moves in room 10. The others come from rooms 10 and 11.
