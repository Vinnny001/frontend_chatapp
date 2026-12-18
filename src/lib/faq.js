// Help → frequently asked questions, by topic (what ChatApp actually does).
export const FAQ = [
  {
    topic: 'Account and signing in',
    items: [
      {
        q: 'Why does a new device ask me to approve the sign-in?',
        a: 'When your account is already signed in somewhere, a new phone or browser has to be approved from a device you have: open ChatApp there and tap the number shown on the new device, or scan its QR code. If you can’t, choose “Email me a code” on the new device.',
      },
      {
        q: 'I logged out but a device still shows as signed in',
        a: 'Open Settings → Linked devices on a device you still use and sign the other one out. ChatApp also retries a sign-out that didn’t reach the server the next time the app opens.',
      },
      {
        q: 'I forgot my password',
        a: 'On the sign-in screen choose “Forgot password?”. We email you a code; entering it lets you set a new password. Resetting the password signs out every other device.',
      },
      {
        q: 'How do I change my username, photo or about?',
        a: 'Settings → tap your photo or name. Your username is how people find you without your phone number.',
      },
    ],
  },
  {
    topic: 'Linked devices and sync',
    items: [
      {
        q: 'What does “Sync” mean on a new device?',
        a: 'Your other device sends the new one your recent chat history, your contacts and current status updates, all end-to-end encrypted. Choose “Don’t sync” to start fresh: you’ll only get messages from now on. You can change it later in Settings → Linked devices.',
      },
      {
        q: 'Why do some messages say “Sent before this device was linked”?',
        a: 'Encryption keys never leave a device. A device that joined later can’t read what was sent before it, unless it synced from another of your devices that still has those messages.',
      },
      {
        q: 'What does “Waiting for this message” mean?',
        a: 'The message was sent while you had no device signed in. It arrives as soon as the sender’s phone is online again, which re-sends it for your new device.',
      },
    ],
  },
  {
    topic: 'Encryption and security',
    items: [
      {
        q: 'Are my messages end-to-end encrypted?',
        a: 'Yes, always: messages, photos, videos, voice notes, polls, calls and status updates are encrypted on your device and only the devices of the people in the chat can read them. Not even ChatApp can.',
      },
      {
        q: 'Encryption couldn’t start on this device',
        a: 'ChatApp needs storage to keep your keys. Free up space (at least 100 MB), or, in a browser, clear the site’s data (the icon left of the address → Site settings → Delete data) and sign in again. Nothing can be sent until encryption works.',
      },
      {
        q: 'Someone I don’t know asked to sign in to my account',
        a: 'Tap “No, it wasn’t me” and change your password with “Forgot password?”. Whoever tried knows your password.',
      },
    ],
  },
  {
    topic: 'Messages and notifications',
    items: [
      {
        q: 'What do the ticks mean?',
        a: 'One tick: sent. Two grey ticks: delivered to their device. Two blue ticks: read. In a group, ticks turn blue when everyone has read it. Open “Message info” on your message to see exactly when.',
      },
      {
        q: 'Can I edit or delete a message?',
        a: 'Edit within 24 hours, and delete for everyone within 48 hours (group admins can delete any message). The other person’s notification and chat show the edit.',
      },
      {
        q: 'Can I reply from a notification?',
        a: 'Yes, on Android: type in the notification’s Reply box. Your reply is encrypted on your phone before it’s sent.',
      },
      {
        q: 'How do I mark a chat as unread?',
        a: 'Long-press (or right-click) the chat and choose “Mark as unread”. A chat also shows as unread again when a message you read is edited.',
      },
    ],
  },
  {
    topic: 'Groups',
    items: [
      {
        q: 'Who can change a group’s settings?',
        a: 'Admins choose, in Group info → Group settings, whether all members or only admins can edit the group’s info, send messages and add people, and whether new members need approval.',
      },
      {
        q: 'What is the group dashboard?',
        a: 'Admins can see how active a group is: messages per day and hour, and members’ activity. It only uses who sent messages and when, never what they say, and members can keep their own activity private in Settings.',
      },
    ],
  },
  {
    topic: 'Status',
    items: [
      {
        q: 'Who can see my status?',
        a: 'Choose in Status → Status privacy: your contacts, your contacts except some, or only some. Updates disappear after 24 hours and are end-to-end encrypted.',
      },
      {
        q: 'Can I see who viewed my status?',
        a: 'Yes: open your status and tap the views count at the bottom.',
      },
    ],
  },
  {
    topic: 'Calls',
    items: [
      {
        q: 'Are calls encrypted?',
        a: 'Yes. One-to-one calls are verified with both devices’ keys (you’ll see “End-to-end encrypted” on the call), and group calls use a key only the people in the call have.',
      },
    ],
  },
  {
    topic: 'Privacy and storage',
    items: [
      {
        q: 'Who sees my phone number and email?',
        a: 'With a username, your number stays private unless you allow it. Your email is only shown if you turn on “Share my email”. Both are in Settings → Privacy.',
      },
      {
        q: 'How do I free up space?',
        a: 'On a phone, open your phone’s storage settings and remove large files or apps you don’t use. ChatApp needs at least 100 MB free to keep your encryption keys and messages.',
      },
    ],
  },
  {
    topic: 'Group payments: roles, leaving and disputes',
    items: [
      {
        q: 'Who is the acting admin, and who is the officiating admin?',
        a: 'Every group with payments has one admin in charge. They’re the acting admin (the group’s creator to start with) until two things are true: the ChatApp team has approved the group’s payments, and their own ID is verified. Only then are they the officiating admin. Either way they start harambees, chamas and bill splits, propose the treasurer and signatories, and approve withdrawals. Until everyone with a money role is verified, the group can hold only a limited amount.',
      },
      {
        q: 'What is the group wallet?',
        a: 'Once a group’s payments are on, it has a group wallet. Anyone in the group who has payments turned on can send money to it at any time: open the chat’s ⋮ menu → Group payments → Send money. You can send it privately (only the admin in charge sees your name) or anonymously. Money leaves the group wallet only when the treasurer asks and the admin in charge and the signatories approve.',
      },
      {
        q: 'Where does the money from a harambee or bill split go?',
        a: 'The admin in charge chooses when starting it: the group wallet, a member’s ChatApp wallet, or one of the group’s registered M-Pesa numbers. A bill split goes to the group wallet unless they choose otherwise. You always see where it goes before you pay (“Goes to …”). If it’s set to move automatically, it moves there as soon as it’s complete (a payment to a member waits while a dispute or vote is open). Money to an M-Pesa number is always paid by the treasurer with approvals. A chama is never paid out automatically: the treasurer pays each round’s receiver, with approvals.',
      },
      {
        q: 'Can a collection’s money be moved to the group wallet later?',
        a: 'Yes. The treasurer or the admin in charge taps “Move to group wallet” on the harambee or bill split, and the other must agree. Signatories aren’t needed and there’s no fee, because the money stays in the group. From then on anything paid to it goes to the group wallet too. Everyone sees the move in the chat.',
      },
      {
        q: 'Where do I vote, and how do I see what’s been decided?',
        a: 'Open the group chat’s ⋮ menu → Votes and decisions. It shows open votes (turning payments on, money roles, disputes), what’s waiting for your approval, requests waiting for others, open disputes and recent results.',
      },
      {
        q: 'How do I hand the admin role to someone else?',
        a: 'Only another group admin can take over (make them an admin first in Group info). An officiating admin first taps “Step down to acting admin” in Group payments, then “Hand over to another admin”. Every other group admin, the new one included, must accept within 72 hours. Until then you stay in charge.',
      },
      {
        q: 'Why can’t I leave the group?',
        a: 'In a group with payments: the admin in charge, the treasurer and signatories can’t simply leave (or be removed), so the group is never left without someone to approve its money. Nobody can leave or be removed while a dispute is open, or while they’re in an active chama. The app tells you which applies.',
      },
      {
        q: 'I’m the admin in charge and want to leave',
        a: 'Hand over to another admin; once they all accept you can leave like anyone. Or use “Ask to leave the group” with your reason (and a document if you have one): the longest-serving other admin becomes acting admin at once, it goes to the ChatApp team, and you leave once they agree. If you’re the only admin, make someone else an admin first.',
      },
      {
        q: 'I’m the treasurer or a signatory and want to stop',
        a: 'In Group payments tap “Step down”, give your reason and add a document if you can. Tick “Also leave the group” if you want to leave too. It becomes a dispute: withdrawals pause until the ChatApp team decides. Then members vote in a replacement. A group always needs a treasurer and at least one signatory to pay money out.',
      },
      {
        q: 'Can the admin remove a treasurer or signatory?',
        a: 'Only through “Remove a treasurer or signatory” in Group payments, with a reason (and evidence if possible). The person can add their side, and the ChatApp team decides. They can’t be removed from the group chat directly.',
      },
      {
        q: 'What happens to my money if I leave a group?',
        a: 'Money you paid in stays with the group; refunds of ended harambees, chamas or bills still go to your wallet. Before leaving you tick a box to confirm (and can add a note). For 72 hours after leaving you can still raise a dispute about the group’s money: Wallet → Groups you left.',
      },
      {
        q: 'What happens when a member is removed?',
        a: 'The admin must give a reason. A dispute opens automatically and the removed member can add their side from Wallet → Groups you left. The ChatApp team decides within 5 days (weekends count): they can add the person back. If it isn’t decided in 5 days it’s dropped and the removal stands. While it’s open, withdrawals pause and nobody else can leave or be removed.',
      },
      {
        q: 'Someone left without paying their bill share',
        a: 'Their unpaid share moves to the bill’s shared balance. Anyone in the group can pay towards it (“Pay towards the shared balance”), any amount up to what’s left. The bill is complete once every share and the shared balance are paid.',
      },
      {
        q: 'Are chama payouts automatic?',
        a: 'No. When everyone has paid a round, the treasurer asks to pay that round’s member, and the admin in charge and every signatory approve. Nothing leaves the pot until they do.',
      },
      {
        q: 'Why can my group only hold KES 10,000?',
        a: 'Until the admin in charge, the treasurer and every signatory are chosen and ID-verified, a group can hold a limited amount (KES 10,000 unless ChatApp sets otherwise), and a treasurer or approvers who aren’t verified yet can ask for or approve payouts only up to that. Verifying IDs lifts the limit. One person can’t be both treasurer and signatory.',
      },
      {
        q: 'Do approvers have to approve in a particular order?',
        a: 'No. The admin in charge and every signatory are asked at the same time and can approve in any order. The money goes as soon as the last one approves; one rejection cancels the request.',
      },
      {
        q: 'Is a message from “ChatApp” real?',
        a: 'The ChatApp team’s account always shows a blue badge next to its name. It may join a group with a dispute, message the people involved, or post a poll to help resolve it. It never asks for your PIN or password: never share them with anyone.',
      },
    ],
  },
];
