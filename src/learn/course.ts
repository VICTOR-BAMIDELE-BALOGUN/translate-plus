// The course every language gets, written once in plain English and translated into the language
// being learnt (see generate.ts). Short, complete sentences translate far better than fragments,
// so every phrase is one. Titles, notes and meanings are translated into the app's language where
// shown, like the Italian course's (localize.ts). `formal` marks phrases said to strangers and officials: in languages
// with a polite form of "you" they are translated with it.

export type CoursePhrase = { en: string; formal?: boolean };
export type CourseTopic = { id: string; title: string; note?: string; phrases: CoursePhrase[] };

const f = (en: string): CoursePhrase => ({ en, formal: true });
const p = (en: string): CoursePhrase => ({ en });

export const COURSE: CourseTopic[] = [
  {
    id: 'essentials',
    title: 'The first twenty',
    note: 'Learn these and you can be polite in almost any situation.',
    phrases: [
      p('Hello.'), p('Good morning.'), p('Good evening.'), p('Goodbye.'), p('Please.'), p('Thank you very much.'),
      p("You're welcome."), f('Excuse me.'), p("I'm sorry."), p('Yes.'), p('No.'), p("I don't understand."),
      f('Could you repeat that, please?'), f('Could you speak more slowly, please?'), f('Do you speak English?'),
      p('I speak a little.'), p('How do you say this?'), p('What does that mean?'), p('Can you help me?'), p('Of course.'),
    ],
  },
  {
    id: 'meeting',
    title: 'Meeting people',
    phrases: [
      p('My name is Anna.'), f('What is your name?'), f('Nice to meet you.'), f('How are you?'), p("I'm fine, thank you."),
      p('I come from Nigeria.'), f('Where are you from?'), p('I live here now.'), p('I am a student.'), p('I work here.'),
      p('This is my friend.'), p('See you tomorrow.'),
    ],
  },
  {
    id: 'calls',
    title: 'On the phone',
    note: 'For calls: start by saying you are using a translation app, so the other person speaks slowly.',
    phrases: [
      f('Hello, can you hear me?'), p('I am using a translation app, so please speak slowly.'), f('Who is speaking, please?'),
      p('I am calling about the appointment.'), f('Could you call me back later?'), p('The line is bad.'),
      p('I will send you a message.'), f('Can you send it to me by text message?'), p('Please wait a moment.'),
      f('Thank you for your help.'), p('I will call you tomorrow.'), p('Goodbye, have a good day.'),
    ],
  },
  {
    id: 'directions',
    title: 'Getting around',
    phrases: [
      f('Where is the station?'), f('How do I get to the city centre?'), p('Is it far from here?'), p('Turn left.'), p('Turn right.'),
      p('Go straight on.'), p('A ticket to the airport, please.'), p('When does the next bus leave?'), p('Which platform is it?'),
      p('Stop here, please.'), p('I am lost.'), f('Can you show me on the map?'),
    ],
  },
  {
    id: 'shops',
    title: 'Shops and money',
    phrases: [
      p('How much does it cost?'), p('That is too expensive.'), p('Can I pay by card?'), p('Do you have a smaller size?'),
      p("I'm just looking."), p('I would like this one.'), p('Can I have a receipt?'), p('Where is the cash machine?'),
      p('Do you have change?'), p('Is there a discount?'), p('I would like to return this.'), p('Can I try it on?'),
    ],
  },
  {
    id: 'food',
    title: 'Food and drink',
    phrases: [
      p('A table for two, please.'), p('Can I see the menu?'), p('I would like water, please.'), p('I am vegetarian.'),
      p('I am allergic to nuts.'), p('Is it spicy?'), p('What do you recommend?'), p('The bill, please.'),
      p('It was delicious.'), p('Can I take this away?'), p('Without sugar, please.'), p('One more, please.'),
    ],
  },
  {
    id: 'home',
    title: 'Home and the landlord',
    phrases: [
      f('Is the flat still available?'), f('Can I come and see it?'), p('How much is the rent per month?'), p('Are the bills included?'),
      p('How much is the deposit?'), p('When can I move in?'), p('The heating does not work.'), p('There is a leak in the bathroom.'),
      f('Can you send someone to fix it?'), p('I need a copy of the contract.'), p('The key does not work.'), p('I am moving out next month.'),
    ],
  },
  {
    id: 'health',
    title: 'Doctor and health',
    phrases: [
      p('I need a doctor.'), p('I would like to make an appointment.'), p('I have a fever.'), p('I have a headache.'),
      p('It hurts here.'), p('I have had it for three days.'), p('I am taking this medicine.'), p('I am pregnant.'),
      f('Do I need a prescription?'), p('How many times a day?'), p('I feel better.'), p('I have health insurance.'),
    ],
  },
  {
    id: 'pharmacy',
    title: 'Pharmacy',
    phrases: [
      p('I need something for a cough.'), p('Do you have painkillers?'), p('I have a sore throat.'), p('I have an allergy.'),
      p('Is this suitable for children?'), p('Should I take it before or after eating?'), p('Does it make you sleepy?'),
      p('Here is my prescription.'), p('Do you have plasters?'), p('Is there a pharmacy open at night?'),
    ],
  },
  {
    id: 'offices',
    title: 'Offices and documents',
    phrases: [
      f('Good morning, I have an appointment.'), p('Here is my passport.'), p('I need to renew my residence permit.'),
      p('Which documents do I need?'), f('Where do I have to sign?'), f('Can you write it down for me?'), p('Which office should I go to?'),
      p('How long will it take?'), p('Do I need to pay a fee?'), p('I have filled in the form.'), p('When will it be ready?'),
    ],
  },
  {
    id: 'bank',
    title: 'Bank',
    phrases: [
      p('I would like to open an account.'), p('I would like to send money abroad.'), p('My card does not work.'),
      p('I have lost my card.'), p('What is the fee?'), p('I need a bank statement.'), p('What is my account number?'),
      p('I would like to change money.'), p('Can I withdraw cash here?'), p('Is there a monthly charge?'),
    ],
  },
  {
    id: 'work',
    title: 'Work and study',
    phrases: [
      p('I am looking for a job.'), p('I have experience in this.'), p('When do I start?'), p('What are the working hours?'),
      p('I will be late today.'), f('Can I ask you a question?'), p('I have finished it.'), p('I need more time.'),
      p('Where is the meeting?'), p('I have a class at nine.'), p('Can you explain it again?'), p('When is the deadline?'),
    ],
  },
  {
    id: 'emergency',
    title: 'Emergencies',
    note: 'In Europe the emergency number is 112 everywhere; elsewhere, learn the local one before you need it.',
    phrases: [
      p('Help!'), p('Call an ambulance!'), p('Call the police!'), p('There has been an accident.'), p('There is a fire.'),
      p('I have been robbed.'), p('Someone is hurt.'), p('I need help now.'), p('Where is the hospital?'), p('My child is lost.'),
      p("I can't breathe well."), p('Please hurry.'),
    ],
  },
  {
    id: 'time',
    title: 'Numbers, days and time',
    phrases: [
      p('What time is it?'), p('It is three o\'clock.'), p('Today is Monday.'), p('See you on Friday.'), p('In the morning.'),
      p('In the afternoon.'), p('Tonight.'), p('Tomorrow at ten.'), p('One, two, three, four, five.'), p('Six, seven, eight, nine, ten.'),
      p('Twenty euros.'), p('It costs one hundred.'),
    ],
  },
];

/** The intro for a language that has no hand-written course. */
export const GENERATED_INTRO =
  'Everyday phrases for living, working and calling in this language. They were translated automatically from English, so a few may sound stiff: check important ones with a native speaker. Tap a phrase to hear it.';
