/**
 * Twelve made-up meetings that go through a made-up shared task list, with the right answer per task written by hand before any run.
 * Everything here is invented. `locked`: not looked at while the instructions are worked on, and run once at the end.
 *
 * tasks:   `name | for | due | state (o, p, d) | bucket`, one per line
 * talk:    `Speaker: words`, or `~12` for twelve lines of small talk that concern no task
 * truth:   task = what was settled, several with `+`: done, started, blocked, dropped, date YYYY-MM-DD, owner NAME
 *          `open KIND`  only proposed, asked or loose: right as a question, wrong as a change
 *          `same`       spoken about, nothing to change (also when something was taken back)
 *          A task that is not named here was not spoken about.
 * actions: `owner: text = task of the list`, or `= -` when it is not in the list
 */
export interface MadeMeeting {
    id: string;
    locked: boolean;
    from: 'excel' | 'picture';
    day: string;
    filler: 'en' | 'de' | 'pt' | 'sv';
    /** Tasks nobody mentions, made up from word lists. */
    noise: number;
    tasks: string;
    talk: string;
    truth: string;
    actions: string;
}

export const MEETINGS: MadeMeeting[] = [
    {
        id: 'm01', locked: false, from: 'excel', day: '2027-01-12', filler: 'en', noise: 25,
        tasks: `
Supplier price list | Anna Berg | 2027-01-15 | p | Buying
Supplier contract renewal | Anna Berg | 2027-02-26 | o | Buying
Training plan for new starters | Ben Moss | 2027-01-20 | p | People
Training room booking | Clara Dunn | 2027-01-19 | o | People
Warehouse labels | Ben Moss | 2027-01-22 | o | Warehouse
Website texts spring campaign | Anna Berg | 2027-01-18 | p | Marketing
Budget sheet Q1 | Clara Dunn | 2027-01-29 | p | Finance
Forklift inspection | Ben Moss | 2027-01-14 | o | Warehouse
Coffee machine replacement | Clara Dunn | | o | Office
Customer survey questions | Anna Berg | 2027-02-05 | o | Marketing`,
        talk: `
Clara Dunn: Morning everyone, let us go through the list from the top.
~6
Anna Berg: The supplier price list went out on Monday, so that one is done.
Clara Dunn: Great, thank you.
Ben Moss: On the training plan for the new starters, I need until the 3rd of February, HR sent their part late.
Clara Dunn: Third of February is fine, let us move it.
~10
Clara Dunn: Warehouse labels, Ben, you have a lot on your plate. I'll take the labels over from Ben.
Ben Moss: Thanks Clara, yes please take them.
Anna Berg: The website texts for spring, they will probably be ready end of the month, I cannot say exactly.
~8
Clara Dunn: Budget sheet for the first quarter, I am still working on it and it will be ready on the 29th as planned.
Ben Moss: The forklift inspection, the inspector cancelled and has no new slot, so we are stuck with that until he calls back.
Anna Berg: Do we still want to replace the coffee machine?
Clara Dunn: No, they repaired it, take the coffee machine off the list, we do not need that any more.
~12
Ben Moss: That is all from my side.`,
        truth: `
Supplier price list = done
Training plan for new starters = date 2027-02-03
Warehouse labels = owner Clara Dunn
Website texts spring campaign = open date
Budget sheet Q1 = same
Forklift inspection = blocked
Coffee machine replacement = dropped`,
        actions: `
Ben Moss: Finish the training plan for the new starters = Training plan for new starters
Anna Berg: Ask the printer for a second quote for business cards = -
Clara Dunn: Take over the warehouse labels from Ben = Warehouse labels`,
    },
    {
        id: 'm02', locked: false, from: 'excel', day: '2027-03-04', filler: 'en', noise: 34,
        tasks: `
Login page redesign | Mira Holt | 2027-03-12 | p | Web
Login error messages | Tom Reyes | 2027-03-12 | o | Web
Payment provider switch | Tom Reyes | 2027-04-30 | p | Backend
Payment report for finance | Iris Vann | 2027-03-19 | o | Backend
Database backup test | Iris Vann | 2027-03-08 | o | Operations
Database upgrade | Iris Vann | 2027-04-15 | o | Operations
App icon refresh | Mira Holt | 2027-03-05 | p | Mobile
Push notifications | Tom Reyes | 2027-03-26 | o | Mobile
Privacy notice update | Mira Holt | 2027-03-10 | o | Legal
Beta tester invitations | Iris Vann | 2027-03-15 | o | Mobile
Accessibility check | Mira Holt | 2027-04-02 | o | Web`,
        talk: `
Iris Vann: Let's start with the web topics.
~5
Mira Holt: The login page redesign is finished, I merged it yesterday evening.
Tom Reyes: Nice. The error messages on the login page I have not touched, they stay as planned.
~9
Tom Reyes: For the payment provider switch, the contract is not signed on their side, so I cannot go on, we are blocked there.
Iris Vann: And the payment report, finance asked whether we can move it to the 26th of March.
Mira Holt: Yes, agreed, the payment report goes to the 26th of March.
~7
Iris Vann: I have started with the database upgrade on the test system this morning, so that one is in progress now.
Tom Reyes: And the backup test?
Iris Vann: The backup test I ran last night, it worked, that is complete.
Mira Holt: App icon, should we maybe drop the app icon refresh?
Tom Reyes: I don't know, let's think about it next time.
~11
Iris Vann: Tom, could you take the beta tester invitations?
Tom Reyes: Hmm, I have to look at my week first.
Mira Holt: The privacy notice moves to the 17th of March. Actually no, wait, legal is in on the 10th, so we keep the 10th for the privacy notice.
~6`,
        truth: `
Login page redesign = done
Login error messages = same
Payment provider switch = blocked
Payment report for finance = date 2027-03-26
Database upgrade = started
Database backup test = done
App icon refresh = open dropped
Beta tester invitations = open owner
Privacy notice update = same`,
        actions: `
Tom Reyes: Look at the week and decide on the beta invitations = -
Iris Vann: Upgrade the database to the new version = Database upgrade
Mira Holt: Write the minutes of the design workshop = -`,
    },
    {
        id: 'm03', locked: false, from: 'picture', day: '2027-02-09', filler: 'en', noise: 8,
        tasks: `
Order new lab coats | Priya | 12 Feb | o | To do
Calibrate the scales | Jonas | 15 Feb | o | To do
Clean the cold room | Priya | 10 Feb | o | To do
Write the safety sheet | Lea | 19 Feb | p | Doing
Sample storage plan | Jonas | 26 Feb | p | Doing
Visitor programme | Lea | 24 Feb | o | To do`,
        talk: `
Lea: Shall we look at the board?
~5
Priya: The lab coats are ordered, I got the confirmation, you can tick off ordering them.
Jonas: The scales, the technician comes on the 22nd of February, so calibrating the scales moves to the 22nd of February.
~6
Lea: The safety sheet is still with me, no change there.
Jonas: I would like to give away the sample storage plan. Priya, would you do the sample storage plan?
Priya: Yes, I will do the sample storage plan from now on.
~5
Lea: The visitor programme is cancelled, the visitors are not coming, so we can delete that.`,
        truth: `
Order new lab coats = done
Calibrate the scales = date 2027-02-22
Write the safety sheet = same
Sample storage plan = owner Priya
Visitor programme = dropped`,
        actions: `
Jonas: Meet the technician for the scales on 22 February = -
Priya: Take over the sample storage plan = Sample storage plan`,
    },
    {
        id: 'm04', locked: false, from: 'excel', day: '2027-01-26', filler: 'de', noise: 27,
        tasks: `
Angebot für Kunde Nordlicht | Petra Lang | 2027-01-29 | p | Vertrieb
Angebot für Kunde Südwind | Petra Lang | 2027-02-05 | o | Vertrieb
Messestand planen | Uwe Kern | 2027-02-12 | o | Marketing
Flyer drucken | Uwe Kern | 2027-02-03 | o | Marketing
Neue Laptops bestellen | Ines Roth | 2027-01-27 | o | IT
Server umziehen | Ines Roth | 2027-02-20 | p | IT
Urlaubsplanung Sommer | Petra Lang | 2027-02-15 | o | Personal
Reisekosten prüfen | Uwe Kern | 2027-01-30 | o | Personal`,
        talk: `
Petra Lang: Guten Morgen zusammen, gehen wir die Liste durch.
~6
Petra Lang: Das Angebot für Nordlicht ist gestern rausgegangen, das ist erledigt.
Uwe Kern: Und Südwind?
Petra Lang: Das Angebot für Südwind verschieben wir auf den 12. Februar, die haben noch Fragen geschickt.
Uwe Kern: Gut, 12. Februar passt.
~8
Uwe Kern: Den Messestand kann ich nicht weiter planen, solange die Messe uns keinen Platz zuteilt. Da hänge ich fest.
Ines Roth: Die neuen Laptops sind bestellt, die kommen nächste Woche, die Bestellung kann man abhaken.
~7
Ines Roth: Beim Server umziehen liegen wir im Plan, der zwanzigste bleibt.
Petra Lang: Die Flyer, brauchen wir die überhaupt noch? Vielleicht lassen wir das Drucken weg.
Uwe Kern: Das überlege ich mir noch.
Petra Lang: Ines, kannst du die Reisekosten prüfen statt Uwe?
Ines Roth: Ja, das mache ich, die Reisekosten prüfe ich.
~6`,
        truth: `
Angebot für Kunde Nordlicht = done
Angebot für Kunde Südwind = date 2027-02-12
Messestand planen = blocked
Neue Laptops bestellen = done
Server umziehen = same
Flyer drucken = open dropped
Reisekosten prüfen = owner Ines Roth`,
        actions: `
Ines Roth: Reisekosten prüfen = Reisekosten prüfen
Uwe Kern: Bei der Messe wegen des Platzes anrufen = -`,
    },
    {
        id: 'm05', locked: false, from: 'excel', day: '2027-04-20', filler: 'en', noise: 40,
        tasks: `
Annual report draft | Nora Finch | 2027-04-30 | p | Reports
Annual report photos | Sam Okoye | 2027-04-23 | o | Reports
Annual report translation | Dev Rao | 2027-05-14 | o | Reports
Volunteer handbook | Sam Okoye | 2027-05-07 | p | Volunteers
Volunteer thank-you event | Nora Finch | 2027-06-11 | o | Volunteers
Grant application City Fund | Dev Rao | 2027-04-28 | p | Funding
Grant application River Trust | Dev Rao | 2027-05-28 | o | Funding
Donor newsletter April | Sam Okoye | 2027-04-22 | p | Funding
Board meeting papers | Nora Finch | 2027-05-04 | o | Board
Insurance renewal | Nora Finch | 2027-04-27 | o | Board`,
        talk: `
Nora Finch: Right, the list. Annual report first.
Nora Finch: The draft of the annual report goes to the 7th of May, we agreed that with the board.
Sam Okoye: The photos for the annual report are all in the folder, finished.
Dev Rao: The translation of the report depends on the draft but we keep the date for now.
~12
Dev Rao: The City Fund application was submitted on Friday, so that is done.
Dev Rao: For the River Trust application I have begun writing, it is under way.
Nora Finch: Who looks after the volunteer handbook now that Sam is moving to events?
Dev Rao: I'll do the volunteer handbook.
Sam Okoye: Great, then the handbook is with Dev.
~14
Sam Okoye: The thank-you event for the volunteers, we said the 18th of June first, but the hall is only free on the 25th of June, so the thank-you event is on the 25th of June now.
Nora Finch: Good, 25th of June it is.
Sam Okoye: The April newsletter for the donors, I'd suggest we push it to the 29th, what do you think?
Nora Finch: Let me ask the director before we decide.
~9
Nora Finch: The papers for the board meeting are not needed, the meeting was cancelled. Delete that task.
~5`,
        truth: `
Annual report draft = date 2027-05-07
Annual report photos = done
Annual report translation = same
Grant application City Fund = done
Grant application River Trust = started
Volunteer handbook = owner Dev Rao
Volunteer thank-you event = date 2027-06-25
Donor newsletter April = open date
Board meeting papers = dropped`,
        actions: `
Nora Finch: Ask the director about the date of the donor newsletter = -
Dev Rao: Write the River Trust grant application = Grant application River Trust
Sam Okoye: Send Dev the files of the handbook = -`,
    },
    {
        id: 'm06', locked: false, from: 'excel', day: '2027-05-11', filler: 'pt', noise: 22,
        tasks: `
Renovar a licença do armazém | Marta Pinto | 2027-05-20 | o | Licenças
Pintar a sala de reuniões | Rui Costa | 2027-05-25 | o | Escritório
Contratar o estagiário | Marta Pinto | 2027-05-31 | p | Pessoal
Atualizar o catálogo | Sofia Melo | 2027-05-18 | p | Vendas
Visitar o cliente do Porto | Rui Costa | 2027-05-14 | o | Vendas
Comparar seguros | Sofia Melo | 2027-06-10 | o | Escritório
Arrumar o arquivo antigo | Rui Costa | 2027-06-30 | o | Escritório`,
        talk: `
Marta Pinto: Bom dia, vamos ver a lista.
~5
Marta Pinto: A licença do armazém já está renovada, chegou ontem o papel, está feito.
Rui Costa: Pintar a sala de reuniões passa para o dia 8 de junho, o pintor só tem vaga nessa altura.
Marta Pinto: Está bem, 8 de junho.
~7
Marta Pinto: O estagiário, a contratação está parada, os recursos humanos congelaram o orçamento e não podemos avançar.
Sofia Melo: O catálogo continua como previsto, acabo na data.
Rui Costa: Não consigo ir ao Porto. Sofia, vais tu visitar o cliente?
Sofia Melo: Sim, eu vou visitar o cliente do Porto.
~6
Sofia Melo: Talvez fosse melhor deixar a comparação dos seguros para julho.
Marta Pinto: Falamos disso noutra altura.
~4`,
        truth: `
Renovar a licença do armazém = done
Pintar a sala de reuniões = date 2027-06-08
Contratar o estagiário = blocked
Atualizar o catálogo = same
Visitar o cliente do Porto = owner Sofia Melo
Comparar seguros = open date`,
        actions: `
Sofia Melo: Visitar o cliente no Porto = Visitar o cliente do Porto
Rui Costa: Pedir a fatura ao pintor = -`,
    },
    {
        id: 'm07', locked: false, from: 'picture', day: '2027-06-15', filler: 'en', noise: 10,
        tasks: `
Menu cards for July | Kofi | 25 Jun | o | Open
Menu photos | Kofi | 22 Jun | o | Open
Repair the dishwasher | Elsa | 16 Jun | p | In work
Staff rota July | Hugo | 20 Jun | o | Open
Terrace furniture | Elsa | 30 Jun | o | Open
Wine tasting evening | Hugo | 9 Jul | o | Open
Order napkins | Kofi | 18 Jun | o | Open`,
        talk: `
Hugo: Quick look at the board before we open.
~4
Elsa: The dishwasher is repaired, the man was here this morning, done.
Kofi: Menu cards for July, the printer needs longer, we get them on the 2nd of July. So the menu cards move to the 2nd of July.
Hugo: OK, 2nd of July.
~5
Hugo: I started on the rota for July, half of it is there.
Elsa: Terrace furniture, I'm waiting for the permit from the town, without it we cannot put anything outside.
Kofi: The wine tasting, Hugo, shall I do that one?
Hugo: Yes, Kofi does the wine tasting evening.
~5
Kofi: Napkins, I order them on Friday as planned.`,
        truth: `
Repair the dishwasher = done
Menu cards for July = date 2027-07-02
Staff rota July = started
Terrace furniture = blocked
Wine tasting evening = owner Kofi
Order napkins = same`,
        actions: `
Kofi: Organise the wine tasting evening = Wine tasting evening
Elsa: Call the town about the permit for the terrace = -`,
    },
    {
        id: 'm08', locked: false, from: 'excel', day: '2027-09-07', filler: 'en', noise: 45,
        tasks: `
Roof leak building 2 | Gus Hale | 2027-09-10 | p | Repairs
Roof inspection building 4 | Gus Hale | 2027-09-24 | o | Repairs
Lift maintenance contract | Vera Lund | 2027-09-30 | o | Contracts
Cleaning contract | Vera Lund | 2027-10-15 | o | Contracts
Fire drill | Omar Aziz | 2027-09-16 | o | Safety
First aid boxes | Omar Aziz | 2027-09-09 | o | Safety
Parking signs | Gus Hale | 2027-09-17 | o | Grounds
Bicycle shed | Omar Aziz | 2027-10-29 | p | Grounds
Heating check before winter | Gus Hale | 2027-10-08 | o | Repairs
Tenant letter about works | Vera Lund | 2027-09-08 | p | Tenants`,
        talk: `
Vera Lund: Let us go through the open points.
~7
Gus Hale: The leak in the roof of building 2 is fixed, they were there on Thursday and it has been dry since.
Vera Lund: And the inspection at building 4?
Gus Hale: That happens on the 1st of October, not in September any more, so please change the inspection of building 4 to the 1st of October.
~9
Vera Lund: The lift contract I hand over to Omar. Omar, you take the lift maintenance contract?
Omar Aziz: Yes, I'll take the lift contract.
Vera Lund: The cleaning contract I keep.
Omar Aziz: The fire drill is on the 16th, all is prepared.
~10
Omar Aziz: The first aid boxes are filled up again in every building, so that's finished.
Gus Hale: The signs for the parking, the ones we ordered are the wrong size. We wait for the supplier to take them back, nothing I can do until then.
Omar Aziz: And the bicycle shed, the owner said no. We stop that, close it please.
~8
Gus Hale: Maybe Omar could do the heating check?
Omar Aziz: We'll see when I'm through with the lift.
Vera Lund: The letter to the tenants went out this morning, done.`,
        truth: `
Roof leak building 2 = done
Roof inspection building 4 = date 2027-10-01
Lift maintenance contract = owner Omar Aziz
Cleaning contract = same
Fire drill = same
First aid boxes = done
Parking signs = blocked
Bicycle shed = dropped
Heating check before winter = open owner
Tenant letter about works = done`,
        actions: `
Omar Aziz: Negotiate the maintenance contract for the lifts = Lift maintenance contract
Gus Hale: Send the photos of the wrong signs to the supplier = -
Vera Lund: Invite the tenants to the summer party = -`,
    },
    {
        id: 'm09', locked: true, from: 'excel', day: '2027-01-19', filler: 'en', noise: 95,
        tasks: `
Data sheet pump P20 | Erik Sand | 2027-01-29 | p | Documents
Data sheet pump P30 | Erik Sand | 2027-02-12 | o | Documents
Test report pump P20 | Lin Wei | 2027-01-22 | p | Testing
Test rig wiring | Lin Wei | 2027-02-05 | o | Testing
Vibration test plan | Lin Wei | 2027-02-19 | o | Testing
Customer visit Harbour Works | Maya Cole | 2027-02-03 | o | Sales
Quotation Harbour Works | Maya Cole | 2027-01-25 | p | Sales
Quotation Island Ferries | Maya Cole | 2027-01-28 | o | Sales
Spare parts catalogue | Paul Ness | 2027-03-15 | p | Service
Service manual update | Paul Ness | 2027-02-26 | o | Service
Service training Lisbon | Paul Ness | 2027-03-03 | o | Service
Gasket supplier approval | Erik Sand | 2027-02-01 | o | Buying
Bearing supplier approval | Erik Sand | 2027-02-01 | o | Buying
Stock count | Paul Ness | 2027-01-21 | o | Warehouse
Crate design | Lin Wei | 2027-02-09 | o | Warehouse`,
        talk: `
Maya Cole: Hello all, long agenda today, we take the list in between.
~150
Erik Sand: The data sheet for the P20 is released, you find it in the system, so that is done.
Erik Sand: The one for the P30 stays on the 12th of February.
~200
Lin Wei: The test report for the P20 needs another week. I can have the test report on the 29th of January.
Maya Cole: Fine, then 29th of January for the test report.
~180
Lin Wei: Wiring of the test rig, I started yesterday with the wiring.
Maya Cole: I had to cancel the visit at Harbour Works, they are closing the site, the customer visit is off, remove it.
~220
Maya Cole: The quotation for Harbour Works was sent on Friday anyway, so that is finished.
Maya Cole: And for the ferries, Paul, can you write the quotation for Island Ferries?
Paul Ness: Yes, I'll write the one for Island Ferries, put my name there.
~160
Paul Ness: The spare parts catalogue is stuck, the drawings are missing and engineering has no time before March.
Paul Ness: Service training in Lisbon, we move it to the 17th of March.
Maya Cole: 17th of March, good, the hotel can do that.
~210
Erik Sand: The gasket supplier, we approved them last week, that task is complete.
Erik Sand: The bearing supplier maybe in March, I don't know yet.
~140
Paul Ness: I suggested to move the stock count to the 28th, but the auditors insist, so it stays on the 21st.
~190
Lin Wei: The crate design, could somebody else do that? I have no time for crates.
Maya Cole: We have to find somebody, I'll think about it.
~60`,
        truth: `
Data sheet pump P20 = done
Data sheet pump P30 = same
Test report pump P20 = date 2027-01-29
Test rig wiring = started
Customer visit Harbour Works = dropped
Quotation Harbour Works = done
Quotation Island Ferries = owner Paul Ness
Spare parts catalogue = blocked
Service training Lisbon = date 2027-03-17
Gasket supplier approval = done
Bearing supplier approval = open date
Stock count = same
Crate design = open owner`,
        actions: `
Paul Ness: Write the quotation for Island Ferries = Quotation Island Ferries
Lin Wei: Finish the report of the P20 pump test = Test report pump P20
Maya Cole: Tell the hotel in Lisbon about the new date = -
Maya Cole: Find somebody who can design packaging = -`,
    },
    {
        id: 'm10', locked: true, from: 'picture', day: '2027-03-16', filler: 'en', noise: 9,
        tasks: `
Book the band | Zoe | 19 Mar | o | To do
Book the hall | Ravi | 17 Mar | p | Doing
Poster design | Zoe | 26 Mar | p | Doing
Ticket sales page | Ravi | 22 Mar | o | To do
Security plan | Ana | 31 Mar | o | To do
Food stalls | Ana | 9 Apr | o | To do
Parking permit | Ravi | 24 Mar | o | To do`,
        talk: `
Ana: Festival meeting, let us look at the board.
~5
Ravi: The hall is booked, signed and paid.
Zoe: The band I could not reach yet, I'll have that by the 19th as it says.
Zoe: The poster, I will have the design on the 2nd of April, the photographer is ill.
Ana: OK, 2nd of April for the poster design.
~6
Ravi: The ticket sales page, I can't do it. Zoe said she would.
Zoe: Yes, I do the ticket sales page.
Ana: I have started the security plan, first version is there.
~4
Ana: Food stalls, perhaps the week after Easter, we have to see.
Ravi: The parking permit, the town says we do not need one, so strike the parking permit.`,
        truth: `
Book the hall = done
Book the band = same
Poster design = date 2027-04-02
Ticket sales page = owner Zoe
Security plan = started
Food stalls = open date
Parking permit = dropped`,
        actions: `
Zoe: Build the page for the ticket sales = Ticket sales page
Ravi: Write to the town about the rubbish bins = -`,
    },
    {
        id: 'm11', locked: true, from: 'excel', day: '2027-02-16', filler: 'sv', noise: 29,
        tasks: `
Uppdatera prislistan | Karin Ek | 2027-02-19 | p | Försäljning
Ny prismodell för service | Karin Ek | 2027-03-31 | o | Försäljning
Boka konferensrum till våren | Lars Dahl | 2027-02-18 | o | Kontor
Byta larm i entrén | Lars Dahl | 2027-03-05 | o | Kontor
Skriva personalhandbok | Eva Norn | 2027-03-12 | p | Personal
Planera introduktion | Eva Norn | 2027-02-26 | o | Personal
Inventera lagret | Lars Dahl | 2027-02-22 | o | Lager
Sälja gamla hyllor | Eva Norn | 2027-03-01 | o | Lager`,
        talk: `
Karin Ek: God morgon, då tar vi listan.
~6
Karin Ek: Prislistan är uppdaterad och ligger ute, så den är klar.
Karin Ek: Prismodellen för service har jag inte hunnit med, men datumet står kvar.
~8
Lars Dahl: Konferensrummet är bokat, det är klart.
Lars Dahl: Larmet i entrén, vi väntar på leverantören som inte har delar, så det står stilla.
~7
Eva Norn: Personalhandboken behöver jag mer tid till, jag blir klar den 26 mars.
Karin Ek: Då flyttar vi personalhandboken till den 26 mars.
Eva Norn: Karin, kan du ta introduktionen?
Karin Ek: Ja, jag tar över att planera introduktionen.
~6
Lars Dahl: Inventeringen av lagret började vi med i går.
Eva Norn: De gamla hyllorna har vi skänkt bort, så vi ska inte sälja dem längre. Ta bort den punkten.
~5`,
        truth: `
Uppdatera prislistan = done
Ny prismodell för service = same
Boka konferensrum till våren = done
Byta larm i entrén = blocked
Skriva personalhandbok = date 2027-03-26
Planera introduktion = owner Karin Ek
Inventera lagret = started
Sälja gamla hyllor = dropped`,
        actions: `
Karin Ek: Planera introduktionen för de nya = Planera introduktion
Lars Dahl: Ringa leverantören om delarna = -`,
    },
    {
        id: 'm12', locked: true, from: 'excel', day: '2027-10-05', filler: 'en', noise: 38,
        tasks: `
Course page autumn | Julia Wren | 2027-10-08 | p | Courses
Course page winter | Julia Wren | 2027-11-12 | o | Courses
Exam timetable | Felix Gray | 2027-10-20 | p | Exams
Exam room list | Felix Gray | 2027-10-22 | o | Exams
Library opening hours | Nina Hall | 2027-10-11 | o | Library
Library system upgrade | Nina Hall | 2027-12-01 | o | Library
Guest lecture November | Julia Wren | 2027-11-04 | o | Events
Open day stands | Felix Gray | 2027-10-30 | o | Events
Scholarship letters | Nina Hall | 2027-10-06 | p | Students
Student survey | Nina Hall | 2027-10-29 | o | Students
Printer lease | Felix Gray | 2027-10-15 | o | Office`,
        talk: `
Nina Hall: Right, shall we take the shared list?
~6
Julia Wren: The course page for the autumn went live this morning, so that is done.
Julia Wren: For the winter page I have not begun, there is time until November.
Felix Gray: The exam timetable is going to be ready on the 27th of October instead.
Nina Hall: All right, 27th of October for the timetable.
~9
Felix Gray: The list of exam rooms, Julia, would you take it?
Julia Wren: Sure, I'll do the list of the exam rooms.
Nina Hall: The opening hours of the library are printed and on the door. Finished.
~8
Nina Hall: The upgrade of the library system, the vendor went bankrupt, so we cannot go on with it at the moment.
Julia Wren: The guest lecture, the speaker said no, so there is no guest lecture in November. Please take it off.
~10
Felix Gray: For the stands at the open day, we could ask for the 6th of November.
Nina Hall: Let us first ask the head.
Nina Hall: The scholarship letters are all posted, yes, completed.
~7
Nina Hall: The student survey, I said it would move to November, but forget that, we keep the 29th of October.
Felix Gray: The printer lease, I am talking to the company, I started on that last week.`,
        truth: `
Course page autumn = done
Course page winter = same
Exam timetable = date 2027-10-27
Exam room list = owner Julia Wren
Library opening hours = done
Library system upgrade = blocked
Guest lecture November = dropped
Open day stands = open date
Scholarship letters = done
Student survey = same
Printer lease = started`,
        actions: `
Julia Wren: Make the list of rooms for the exams = Exam room list
Nina Hall: Ask the head about the date of the open day = -
Felix Gray: Order paper for the printer = -`,
    },
];

export const FILLER: Record<MadeMeeting['filler'], string[]> = {
    en: [
        'Can everybody hear me all right, the sound was poor last time.', 'I was on the train this morning and it was late again.', 'Let me just close the door, it is loud outside.',
        'Before I forget, the canteen has a new menu this week.', 'I think we all have the same view on that.', 'Yes, I see what you mean.', 'That reminds me of what we did two years ago.',
        'It has been raining since the weekend, my garden is under water.', 'Could you say that again, I lost the connection for a moment.', 'The numbers for last month look quite normal to me.',
        'We had a good talk with the other team about how we work together.', 'I do not have a strong opinion there.', 'Somebody left their umbrella in the meeting room.', 'In general I would say we are in good shape.',
        'My daughter starts school this year, so mornings are busy.', 'Let us not go into every detail here.', 'There was an article about it in the paper yesterday.', 'I agree with most of that.',
        'We should talk less and listen more, as my old boss used to say.', 'Sorry, I was on mute.', 'That is a fair point and I had not looked at it like that.', 'The weather should be better next week.',
        'I have another call at eleven, just so you know.', 'People were happy with how it went, from what I heard.', 'It depends on how you look at it.', 'We can come back to the general question another time.',
        'Thank you for the summary, that was clear.', 'I am not sure whether that is still true today.', 'The new colleague seems very nice.', 'OK, go on, I am listening.',
    ],
    de: ['Hört ihr mich alle gut?', 'Der Zug hatte heute wieder Verspätung.', 'Ja, das sehe ich genauso.', 'Moment, ich mache kurz die Tür zu.', 'In der Kantine gibt es heute Fisch.', 'Das erinnert mich an letztes Jahr.', 'Das Wetter soll besser werden.', 'Ich war kurz weg, die Verbindung war schlecht.', 'Im Großen und Ganzen läuft es gut.', 'Dazu habe ich keine feste Meinung.', 'Die neue Kollegin ist sehr nett.', 'Gut, dann weiter.'],
    pt: ['Estão a ouvir-me bem?', 'O comboio chegou atrasado outra vez.', 'Sim, concordo com isso.', 'Esperem, vou só fechar a porta.', 'Hoje há peixe na cantina.', 'Isso lembra-me o ano passado.', 'Parece que o tempo vai melhorar.', 'Perdi a ligação por um momento.', 'De um modo geral estamos bem.', 'Não tenho uma opinião forte sobre isso.', 'A nova colega é muito simpática.', 'Bom, continuamos.'],
    sv: ['Hör ni mig bra?', 'Tåget var försenat igen i dag.', 'Ja, det håller jag med om.', 'Vänta, jag ska bara stänga dörren.', 'Det är fisk i matsalen i dag.', 'Det påminner mig om förra året.', 'Vädret ska visst bli bättre.', 'Jag tappade förbindelsen en stund.', 'På det stora hela går det bra.', 'Jag har ingen stark åsikt om det.', 'Den nya kollegan är väldigt trevlig.', 'Bra, då går vi vidare.'],
};

/** Tasks nobody mentions: verb, thing and place, so many of them look like real ones and like each other. */
export const NOISE = {
    verbs: ['Review', 'Prepare', 'Update', 'Collect', 'Archive', 'Compare', 'Plan', 'Translate'],
    things: ['onboarding checklist', 'meeting room screens', 'travel policy', 'phone list', 'recycling contract', 'visitor badges', 'intranet start page', 'key register', 'energy figures', 'complaints log', 'plant care', 'postage costs'],
    buckets: ['General', 'Later', 'Ideas'],
};
