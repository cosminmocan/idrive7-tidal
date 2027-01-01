# Which songs are kept in the car

`native/cmocan-tidal/saved.js`, with "Keep songs" on (off by default). The room is 2 GB at most, about 210 songs, and 1 GB of the
storage always stays free. The question is only which songs are in it.

## The rule

- A listen gives a song up to 1 point: all of it from half the song on, less for less, none under 30 seconds (of a song under a
  minute: under half of it). A part jumped over is not listened to.
- A point is worth half after 14 days, a quarter after 28, and so on.
- While there is room, every song listened to is kept. Not when it was left before it had come down whole, when it is too long to be
  held in memory (an hour-long mix), or when the service stops in the middle of it; its points count all the same.
- When it is full, a song comes in only if the songs that have to go for it each have fewer points than it has. Else nothing changes.
- Songs that are not kept, or went, keep their points too (the best 3000), so a song that comes back does not begin at zero.

This is known as LRFU, or LFU with aging: between "the one not played for longest goes" (LRU) and "the one played least goes" (LFU).
The half-life says how near it is to which.

## Why this one

Tried on the public Last.fm 1K data: two years and more of listening, 147 people with enough of it, two hours of each day (the two
hours they listen most in, as a stand-in for the drive), 210 songs of room. How many of the songs played were in the car already:

| Rule | From the car | Written per 100 songs |
|---|---|---|
| Most played ever goes last (LFU) | 19.7 % | 10 |
| Before 0.1.11: kept after the second time, the one not played for longest goes | 22.9 % | 23 |
| W-TinyLFU (Caffeine's), 1 % and 20 % window | 22.5 %, 27.3 % | 78, 73 |
| First in, first out | 28.4 % | 72 |
| Every song kept, the one not played for longest goes (LRU) | 29.3 % | 71 |
| **Points that halve in 14 days** | **29.6 %** | 70 |
| Points that halve in 30 days | 29.9 % | 70 |
| Knowing the future (no rule can do better) | 42.6 % | 17 |
| No limit to the room | 45.8 % | 54 |

The program that tried the rules is not in this repository: it is a simulation of songs of one size, a play being a whole listen. The
data is `userid-timestamp-artid-artname-traid-traname.tsv` of "Last.fm Dataset - 1K users" (O. Celma).

Most of the gain is from keeping a song the first time: waiting for the second time misses the one play that was going to be
repeated. The points add little to that on average, but they keep a favourite through a week of something else. 14 and 30 days
are as good as the same; 14 follows a change of taste sooner.

What it costs: about three times as much is written. At 35 songs a day that is some 200 MB a day, little for the unit's storage.

## What is not known

- The data has no skips and no length listened to: the part with less than a whole point is judgement, not measured.
- It is people at their computers, not in this car. The debug log tells of each song whether it came from the car (`start`, `from`)
  and how long it was listened to (`played`, `heard_s`): the real share can be counted from that.

## The clock

The head unit may not know the date at the start of a drive, or have it wrong. So the points do not fade by the date itself but by
the index's own clock: from listen to listen it goes on by the time between them. More than 30 days is no time at all (a holiday, or
a wrong date), a date before the last one is passed over, and a leap ahead is left when the date comes back behind it.

Tried with a wrong date at the start of every drive for 90 days: the clock is right to a day for most of them, and off once by three
weeks at most for the rest. In two cases it stands still, and the songs played most ever stay: when the unit falls back to one
fixed date that is later than this release and more than 30 days before the install, and after it has shown a date years ahead for
more than 30 days with no right one between. Songs are still kept then, and the limits hold. What the unit really shows before it
knows better is not known yet.
