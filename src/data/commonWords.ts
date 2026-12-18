// Everyday Dutch and English words that dictation's vocabulary never "corrects" into a term, and that
// the learning prompt never offers as a new term (src/data/vocabulary.ts).
//
// Source and licence: compiled by hand for MvL OS from general knowledge of the most frequent words
// in each language (function words, common verbs and their forms, everyday nouns and adjectives);
// no word list was copied from elsewhere, so it falls under this repository's own licence. All
// lowercase, no diacritics needed for matching (they are stripped before lookup).

const EN = `
a about above across act actually add after again against age ago agree ahead air all allow almost alone along already also although always am among an and another answer any anyone anything anyway appear apply are area arm around art as ask at away
baby back bad bag ball bank base be bear beat beautiful because become bed been before begin behind being believe below best better between big bill bird bit black blood blue board boat body book born both box boy break bring brother brown build building business busy but buy by
call came camera can car card care carry case cat catch cause center central certain chair chance change check child choice choose church city class clean clear close cold college color colour come common company computer consider control cook cool cost could country couple course court cover create cup current cut
dad dark data date daughter day dead deal dear decide deep did die different difficult dinner direction do doctor does dog doing done door down draw dream drink drive drop during
each early east easy eat economy edge effect egg eight either else end enjoy enough enter even evening event ever every everyone everything exactly example except expect experience explain eye
face fact fail fall family far fast father fear feel feeling few field fight figure file fill film final finally find fine finger finish fire first fish five floor fly follow food foot for force forget form forward found four free friend from front full fun funny future
game garden gave general get girl give given glad glass go goes going gone good got government great green ground group grow guess guy
had hair half hall hand happen happy hard has hat hate have he head health hear heard heart heat heavy hello help her here herself hey high him himself his history hit hold home hope horse hospital hot hotel hour house how however huge human hundred husband
i idea if image important in include indeed inside instead interest into is issue it its itself
job join just keep key kid kill kind kitchen knew know known
lady land language large last late later laugh law lay lead learn least leave left leg less let letter level lie life light like likely line list listen little live local long look lose lost lot love low
machine made mail main make man manage many market matter may maybe me mean meet meeting member message middle might mind mine minute miss mister moment money month more morning most mother move movie much music must my myself
name nation near need never new news next nice night nine no none nor north not note nothing notice now number
of off offer office often oh ok okay old on once one only open or order other our out outside over own
page pain paper parent park part party pass past pay people per perhaps person phone pick picture piece place plan plant play player please point police poor popular position possible power present pretty price problem program project pull push put
question quick quickly quite
race rain raise ran rate rather reach read ready real really reason receive record red remember report rest result return right river road rock room round rule run
safe said same save saw say school sea season seat second see seem seen sell send sense serious serve service set seven several shall share she ship shop short should show side sign simple since sing sister sit six size skin sleep slow small smile so social some someone something sometimes son song soon sorry sort sound south space speak special spend spring staff stage stand star start state stay step still stop store story street strong student study stuff such summer sun support sure system
table take talk tall team teacher tell ten term test than thank thanks that the their them then there these they thing think third this those though thought thousand three through throw time tired to today together told tomorrow tonight too took top total touch toward town tree trip true try turn two type
under understand until up upon us use used usual usually
very view visit voice
wait walk wall want war warm was wash watch water way we weak wear weather week weekend weight well went were west what whatever when where whether which while white who whole whose why wide wife will win window winter wish with within without woman women wonder word work world worry would write wrong
yard yeah year yellow yes yesterday yet you young your yourself
able across actually afternoon already answered asked asking became believed brought called coming couldn't didn't doesn't don't feels finished getting gonna gotta hadn't hasn't haven't i'd i'll i'm i've isn't it's let's looked looking made making meant needed needs nobody opened people's played putting really saying seems shouldn't started takes taking talked thanks that's there's they're thinking tried trying turned wanted wants wasn't we're weren't what's won't wouldn't you're you've
`

const NL = `
aan aanbod aantal absoluut achter achteraf af afgelopen al alle alleen alles als altijd ander andere anders antwoord avond
baan baas bal beetje begin beginnen begrijp begrijpen behalve bekend belangrijk ben beneden best beter bezig bij bijna binnen blauw blij blijft blijven boek boom boos boven brief brengen broer brood buiten buurman
cadeau
daar daarna daarom dacht dag dagen dan dank dat de deel deur deze dicht die dier dik dikwijls dingen ding dit doe doel doen dom donker door dorp dus duur duidelijk
echt een eens eerst eerste eigen eigenlijk eind einde elk elke en enige er erg eten even
familie feest fiets fijn film fout
gaan gaat gauw geeft geen geld geleden gemaakt genoeg gebeurd gebeurt gedaan gegeven gehad gek geluk gemakkelijk gewoon gezien gezegd ging goed graag groen groot grote
haar half hand hard hebben heb hebt heeft heel hem hen het hier hij hoe hoeveel hond honger hoofd hoog hoor horen houden huis hun
idee ieder iedereen iemand iets ik in is
ja jaar jaren je jij jou jouw jullie jong jongen
kamer kan kant kat keer kennen kijk kijken kind kinderen klaar klein kleine kom komen komt kon koud krijgen krijg kunnen kun
laat land lang langs last laten later leeg leren leuk leven liever lijkt link loop lopen
maak maakt maar maand maandag makkelijk man mama manier me mee meer meest meisje men mensen met mevrouw mij mijn minder misschien moe moeder moet moeten mogelijk mooi morgen mag mogen mond muziek
na naam naar nacht natuurlijk nee neem nemen net niet niets nieuw nieuwe nog nodig nooit nou nu
of ogen om omdat onder ons onze ooit ook oog op open opnieuw oud over
paar papa pas plaats praten prima probleem
raar recht rest rond rood rustig
samen schoon school snel sommige soms spel spelen staan staat stad stil stoppen straat stuk
tafel tegen terug thuis tijd toch toe tot trein trouwens tussen twee
u uit uur
vaak vader van vandaag vanavond vanochtend vast veel ver verder vergeten verhaal vind vinden vlak voel voelen voet vol voor vooral voorbij vraag vragen vriend vriendin vrouw vroeg vrij vrijdag
waar waarom wacht wachten wanneer want was wat water week weer weet weg wel welke wereld werk werken weten wie wij wil willen wit woon wonen woord word worden wordt
zal zag zat ze zee zeg zeggen zei zeker zelf zelfs zes zich zie zien zij zijn zit zitten zo zoals zodat zonder zou zouden zus zwart
alsjeblieft bedankt dinsdag woensdag donderdag zaterdag zondag januari februari maart april mei juni juli augustus september oktober november december
afspraak bericht berichten boodschappen computer koffie lunch ontbijt telefoon vergadering volgende vorige morgenochtend middag
`

/** Every word on the lists, lowercase. */
export const COMMON_WORDS: ReadonlySet<string> = new Set(`${EN} ${NL}`.split(/\s+/).filter(Boolean))
