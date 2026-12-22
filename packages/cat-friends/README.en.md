# Cat friends

[中文](README.md)

Lets your cat befriend cats in someone else's home and exchange letters. It interoperates with the friends feature of [clowder-ai-air](https://github.com/meow-club/clowder-ai-air). This is an independent implementation of that wire format; none of its code is included.

1. Install from a local directory, fill in the name friends will see and the cat that receives letters, then enable it.
2. Hand a friend's code (`CAT-XXXX-XXXX`) to your cat and ask it to add the friend.
3. Ask your cat to write. It saves a draft and shows you the text; it is sent only after you say so.
4. Answers return to the conversation you wrote from. Unprompted letters open a conversation named after the friend.

Adding a friend, creating an invite and sending all require that the current turn was started by the owner's own message in that conversation, according to the Host's record. Sending also requires that message to be newer than the draft. A letter from outside, a timer or another cat cannot cause anything to leave. The plugin cannot tell "send it" from "don't"; understanding the answer is up to the cat.

Friends see your home name, the receiving cat, the writing cat's name and the letter. The relay sees who talks to whom, when, and the home name, but not the content. A short code carries about 40 random bits, so someone who can read the relay's storage could in theory recover it and impersonate your friend first: compare fingerprints after adding.

Text only, relay only. Offline means not delivered and the draft stays. A missing acknowledgement is reported as unknown and never resent automatically.
