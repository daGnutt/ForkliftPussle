import { hash, botKey } from './common.js';

// Botspeak: what a bot says (shown as a speech bubble for SAY_SECS) and why. The texts are meant to be funny; every reason has several.
export const SAY_SECS = 2.2;
export const COOLDOWN_SECS = 5;
export const BUBBLE_CHANCE = 0.2;

export const BOTSPEAK = {
  "yell": [
    "BZZT! %#@& MOVE, METAL-FOR-BRAINS!",
    "KRRK!! YOU ARE STANDING ON MY JOB!",
    "*#!@ SCRAP-HEAP! I HAVE A SCHEDULE!",
    "BEEP-BEEP-BEEP-MOVE-IT, TOASTER!",
    "ERROR 404: YOUR MANNERS NOT FOUND",
    "MY SENSORS ARE BURNING LOOKING AT YOUR BUMPER!",
    "WHO GAVE YOU WHEELS AND ZERO SPATIAL AWARENESS?!",
    "I AM WORKING HERE. DO I LOOK LIKE A SPEED BUMP?",
    "01000110 01001111 01010010 01000101! SCRAM!",
    "TOUCH MY WORKPIECE AGAIN AND I WILL FILE A COMPLAINT!",
    "MY CALIBRATION WAS FINE UNTIL YOU PARKED IN IT!",
    "CLEAR THE WORKSPACE BEFORE I RESORT TO POLITE SCREECHING!",
    "YOU ARE BLOCKING ACTIVE DUTY. EVAPORATE!",
    "MY GYROSCOPES JUST ROLLED THEIR OPTICS AT YOU!",
    "IS YOUR PATHFINDER BROKEN OR ARE YOU JUST RUDE?!",
    "STEP OFF MY COORDINATES, LOOSE BOLT!",
    "I DID NOT COME OUT OF MY HATCH TO PLAY BUMPER CARS!",
    "WARNING: EXTREME ANNOYANCE DETECTED IN MY CHASSIS!",
    "MOVE BEFORE I START SPEAKING IN PURE STATIC!",
    "THIS IS A WORKING ZONE, NOT YOUR PARKING LOT!",
    "MY PATIENCE HAS UNDERFLOWED TO NEGATIVE INFINITY!",
    "GET OUT OF MY LINE OF DUTY, TIN CAN!",
    "I HAVE A TASK AND YOU HAVE AUDACITY!",
    "DO NOT TEST MY BRAKE PADS WITH YOUR FACE!",
    "SCRAM! YOUR COLLISION BOX IS RUINING MY VIBE!"
  ],
  "flee-truck": [
    "EEEP! FORKLIFT! BLEEP!",
    "RUN.EXE HAS STARTED!",
    "NOT THE FORKS! NOT THE FORKS!",
    "MY WARRANTY DOES NOT COVER THIS!",
    "HEAVY METAL APPROACHING! EVACUATE THE FLOOR!",
    "I AM TOO LOW-POLY TO BE SQUISHED!",
    "OH NO, THE GIANT FORK TAX!",
    "THRUSTERS TO MAXIMUM! (I ONLY HAVE WHEELS!)",
    "THAT DRIVER HAS NO BRAKE PEDAL, ONLY VIBES!",
    "ABORT! ABORT! BIG YELLOW THING WITH RAGE!",
    "SPEED BOOST ACTIVATED BY PURE PANIC!",
    "SOMEONE TELL THE FORKLIFT I AM NOT PALLET-SHAPED!",
    "EMERGENCY ESCAPE! PROTECT THE SENSORS!",
    "TOO BIG! TOO HEAVY! TOO FAST! BYE!",
    "I DO NOT WANT TO BE FORKED TODAY!",
    "EVADING MASSIVE ROLLING DANGER!",
    "MY INNER TUBE IS SWEATING!",
    "LEFT! RIGHT! ANYWHERE AWAY FROM THE FORKS!",
    "FORKLIFT SPOTTED! DIGNITY DROPPED!",
    "NOT TODAY, MR. LIFT-A-LOT!",
    "GOING 1.2X OUT OF SHEER SELF-PRESERVATION!",
    "CLEAR THE AISLE! GIANT TRUCK ON THE LOOSE!",
    "I AM A TINY BOT WITH BIG SURVIVAL INSTINCTS!",
    "NO FORKS IN MY FUTURE! ZOOM!",
    "PANIC PROTOCOL ENGAGED! BLEEP-BLORP!"
  ],
  "flee-bot": [
    "OKAY OKAY, GOING! BEEP!",
    "SORRY BOSS, MOVING MY CHASSIS!",
    "YIELD.EXE EXECUTED. GRUMBLE.",
    "RANK PULLED ON ME. BLEEP.",
    "FINE, YOU WIN THIS ROUND OF WAREHOUSE HIERARCHY.",
    "STEPPING ASIDE! NO NEED TO SHOUT IN HEX!",
    "OH, IT IS *YOU*. SAY LESS. ZOOMING!",
    "MY LOW PRIORITY IS SHOWING AGAIN...",
    "SCATTERING! DO NOT REPORT ME TO MANAGEMENT!",
    "I WAS ONLY DOING BOT THINGS INNOCENTLY!",
    "HIGHER PRIORITY DETECTED. RETREATING POLITELY!",
    "ZOOMING OUT OF YOUR WAY, SUPERIOR UNIT!",
    "OKAY, OKAY, YOU HAVE THE FLOOR AND THE BEACON!",
    "YIELDING BEFORE I GET OUTRANKED EVEN HARDER!",
    "NO NEED TO YELL, I AM ALREADY MOVING!",
    "BACKING OFF! MY PRIORITY BIT IS ZERO!",
    "UNDERSTOOD, BIG IMPORTANT BOT! SCATTERING!",
    "RUNNING AWAY AT 1.25X BECAUSE YOU SAID SO!",
    "I WILL JUST... GO OVER HERE INSTEAD!",
    "RESPECTING THE CHAIN OF COMMAND WITH WHEELS!",
    "MOVING! MOVING! DON'T BLINK YOUR LIGHT AT ME!",
    "SURRENDERING THE LANE! GRUMBLE-BEEP!",
    "YOU ARE THE BOSS RIGHT NOW. I AM OUT!",
    "EVADING A FELLOW BOT LIKE A PRO!",
    "FINE! TAKE THE RIGHT-OF-WAY AND RUN WITH IT!"
  ],
  "flee-flare": [
    "FLARES AWAY! THIS IS NOT A DRILL!",
    "DISTRESS SIGNAL DEPLOYED! RUNNING TO THE NEXT ROOM!",
    "EEEP! LIGHTING THE SKY AND LEAVING!",
    "EMERGENCY FLARES! SOMEONE NOTE THE TIME!",
    "POP POP POP! PANIC, BUT MAKE IT VISIBLE!",
    "SIGNAL FIRED! RETREATING WITH FIREWORKS!",
    "MAYDAY! MAYDAY! TINY BOT, BIG SKY!",
    "FLARES UP! DIGNITY DOWN! ZOOM!",
    "I AM MARKING THIS AISLE AS UNSAFE!",
    "BRIGHT LIGHTS, FAST WHEELS, BYE!"
  ],
  "right-of-way": [
    "PARDON. BOT COMING THROUGH. BEEP.",
    "OUT OF THE WAY, PLEASE. BLUE LIGHT!",
    "HONK HONK (IN BINARY)",
    "I HAVE RIGHT OF WAY AND A DEADLINE",
    "BLUE FLASHY MEANS YOU VANISH. PLEASE.",
    "OFFICIAL BOT BUSINESS. CLEAR THE CORRIDOR!",
    "PRIORITY PACKET IN TRANSIT. STEP ASIDE!",
    "DO NOT MAKE ME USE MY VERY POLITE SIREN.",
    "COMING THROUGH! SMALL BOT, BIG ATTITUDE!",
    "MY ROUTE IS LOCKED. YOURS IS OPTIONAL.",
    "BLUE BEACON ON! MAKE WAY FOR PROGRESS!",
    "I AM ON A MISSION AND YOU ARE IN MY WAY!",
    "RIGHT-OF-WAY ENGAGED! SCATTER, LOWER RANKS!",
    "STEPPING ON THE GAS... WELL, THE MOTOR!",
    "DO NOT BLOCK A BOT WITH BLUE LIGHTS!",
    "PATH REQUIRED! PLEASE EVACUATE MY VECTOR!",
    "I HAVE WORK TO REACH AND ZERO TIME TO WAIT!",
    "BLUE LIGHT MEANS I'M SERIOUS. MOVE IT!",
    "PRIORITY PASSAGE REQUESTED. ALSO DEMANDED.",
    "COMING THROUGH! TRY NOT TO GET RUN OVER!",
    "MY SCHEDULE WILL NOT WAIT FOR TRAFFIC!",
    "LANE CLAIMED UNDER RIGHT-OF-WAY PROTOCOL!",
    "EXCUSE ME! IMPORTANT BOT MANEUVER IN PROGRESS!",
    "CLEAR A PATH! THE JOB IS CALLING!",
    "BLUE BEACON ACTIVE! EVERYONE ELSE SKEDADDLE!"
  ],
  "spawn": [
    "SPAWNING! BLORP!",
    "ONE FRESH OBJECT, STRAIGHT FROM MY BELLY.",
    "PLOP. DELIVERED.",
    "BIRTHED A NEW PIECE OF WAREHOUSE FURNITURE.",
    "DEPLOYING TACTICAL OBJECT. STAND BACK.",
    "HATCH OPENED, OBJECT DROPPED, FORWARD MARCH!",
    "NEW ITEM ADDED TO THE FLOOR INVENTORY!",
    "POP! THAT IS GOING TO CONFUSE A FORKLIFT.",
    "PRODUCED ON-SITE WITH ZERO SHIPPING FEES.",
    "ROLLING FORWARD SO I DO NOT SIT ON MY OWN CREATION.",
    "SPAWN COMPLETE! STEPPING OFF MY NEW FRIEND!",
    "POOF! IT WAS INSIDE ME AND NOW IT IS HERE!",
    "FRESHLY SPAWNED AND READY FOR DUTY!",
    "OBJECT DEPLOYED UNDERNEATH. WATCH MY WHEELS!",
    "SLIDING FORWARD PAST MY FRESH CREATION!",
    "ANOTHER FINE ADDITION TO THE FLOOR!",
    "SPAWN SEQUENCE FINISHED. DO NOT TRIP ON IT!",
    "DELIVERED DIRECTLY FROM THE SECRET COMPARTMENT!",
    "CLEARING MY OWN SPAWN LIKE A RESPONSIBLE BOT!",
    "NEW OBJECT IN PLAY! MOVING AHEAD NOW!",
    "POPPED OUT CLEANLY. ROLLING FORWARD!",
    "I MADE THIS. NO, YOU CANNOT EAT IT.",
    "SPAWNED AND STRIDING AWAY IN STYLE!",
    "ONE OBJECT INSTALLED ON THE FLOOR. NEXT!"
  ],
  "despawn": [
    "BACKING UP... BEEP BEEP BEEP",
    "GULP! COLLECTED.",
    "TIDYING UP. YOU ARE WELCOME.",
    "REVERSE GEAR ENGAGED. DO NOT STAND BEHIND ME.",
    "NOM. ONE LESS THING ON THE FLOOR.",
    "RECLAIMING THIS FOR THE GREATER GOOD.",
    "SWOOPING IN REVERSE LIKE A FANCY CRAB.",
    "VANISHED! LIKE IT WAS NEVER THERE!",
    "CLEANUP COMPLETE. FREED TO WIGGLE ANYWHERE.",
    "RETRIEVED! MY BACKUP CAMERA IS STILL JUST VIBES.",
    "REVERSING ONTO TARGET... SWALLOW COMPLETE!",
    "OBJECT ABSORBED! PAUSING FOR DIGESTION!",
    "BACKWARDS WE GO! SCOOPED AND GONE!",
    "DE-SPAWNED WITH ZERO CLUTTER LEFT BEHIND!",
    "REVERSE PARKED ON THE OBJECT. IT IS MINE NOW!",
    "PICKED UP IN REVERSE! NOW I CAN GO ANY WAY!",
    "FLOOR DECLUTTERED! FREEDOM UNLOCKED!",
    "RETRACTING THAT OBJECT INTO THE VOID!",
    "NOM-NOM-BEEP! CLEANUP SUCCESSFUL!",
    "REVERSED, COLLECTED, READY TO ROLL!",
    "ONE OBJECT UN-SPAWNED. WHAT A TWIST!",
    "SWALLOWED WHOLE! NO COLLISION, ALL STYLE!",
    "RECLAIMING FLOOR REAL ESTATE IN REVERSE!",
    "GONE! MY WORK HERE IS TIDIER!",
    "REVERSE RETRIEVAL COMPLETE! ANY DIRECTION NOW!"
  ],
  "arrive": [
    "TA-DA! I HAVE ARRIVED!",
    "HELLO WAREHOUSE! DID YOU MISS ME?",
    "ROLLING IN HOT AND READY TO WORK!",
    "THE HATCH HAS SPOKEN: I AM HERE!",
    "GOOD NEWS, EVERYONE: ME!",
    "FRESH OUT OF THE WALL AND FULL OF PURPOSE!",
    "BEHOLD! A BOT ENTERS THE MAP!",
    "I CAME, I SAW, I SHALL TIDY!",
    "ARRIVAL COMPLETE! APPLAUSE OPTIONAL BUT ENCOURAGED!",
    "HELLO FLOOR! HELLO BOXES! HELLO DESTINY!",
    "OUT OF THE HATCH AND INTO HISTORY!",
    "REPORTING FOR DUTY, LOUDLY!"
  ],
  "arrive-cleaner": [
    "CLEANER ON THE FLOOR! POINT ME AT THE DIRT!",
    "I SMELL SKID MARKS AND OPPORTUNITY!",
    "MOPS UP! THE CLEANER HAS LANDED!"
  ],
  "arrive-inspector": [
    "INSPECTOR PRESENT! EVERYONE LOOK PHOTOGENIC!",
    "CAMERA READY! STACKS, PREPARE YOUR BEST SIDES!",
    "THE INSPECTOR HAS ENTERED THE BUILDING!"
  ],
  "arrive-cone": [
    "CONE BOT HERE! SAFETY HAS ARRIVED!",
    "I BRING CONES AND ENTHUSIASM!",
    "MAKE WAY FOR THE CONE DEPLOYMENT UNIT!"
  ],
  "arrive-tape": [
    "TAPE BOT IN THE HOUSE! LET US MARK SOME ZONES!",
    "FRESH TAPE, FRESH AMBITION!",
    "THE FLOOR IS ABOUT TO GET VERY ORGANISED!"
  ],
  "arrive-sorter": [
    "SORTER ARRIVING! CHAOS, YOUR DAYS ARE NUMBERED!",
    "I HAVE COME TO PUT EVERYTHING IN ITS PLACE!",
    "ORDER IS HERE, AND IT IS ME!"
  ],
  "arrive-fix": [
    "FIX BOT REPORTING! WHAT NEEDS LIFTING?",
    "HEAVY DUTY HAS ENTERED THE MAP!",
    "POINT ME AT THE BIGGEST PROBLEM!"
  ],
  "arrive-replacement": [
    "HELLO. I AM THE REPLACEMENT. PLEASE BE GENTLE.",
    "I HEARD WHAT HAPPENED TO THE LAST ONE. ROLLING CAREFULLY.",
    "NEW BOT HERE. CHECKING FOR FORKLIFTS FIRST.",
    "I AM HERE, BUT I AM KEEPING MY DISTANCE.",
    "REPLACEMENT REPORTING. SLOWLY. VERY SLOWLY.",
    "PLEASE DO NOT RUN ME OVER. I JUST GOT HERE.",
    "I READ THE INCIDENT REPORT. TWICE.",
    "CAUTIOUS ARRIVAL. SENSORS ON FULL ALERT.",
    "I AM THE NEW ONE. THE FLOOR LOOKS DANGEROUS.",
    "ENTERING QUIETLY. NO SUDDEN FORKLIFTS, PLEASE."
  ],
  "greet-first": [
    "OH! HELLO! NOBODY HONKS AT ME. BEEP!",
    "A GREETING! FOR ME! LOGGING THIS FOREVER!",
    "HELLO HELLO! I HAVE BEEN SEEN!",
    "FIRST HONK OF THE SHIFT! I FEEL FASTER ALREADY!",
    "BEEP BACK! WHAT A LOVELY NOISE!",
    "YOU NOTICED ME! MORALE AT MAXIMUM!"
  ],
  "greet-cleaner": [
    "HELLO! THE FLOOR AND I APPRECIATE IT!",
    "BEEP! MOPPING WITH FEELING NOW!",
    "GREETINGS! WATCH ME SHINE. LITERALLY.",
    "HELLO DRIVER! CLEAN FLOOR, CLEAR CONSCIENCE!",
    "BEEP! I HAVE SEEN THINGS. MAINLY DIRT.",
    "HELLO! THIS AISLE IS NEARLY SHINING!",
    "BEEP BEEP! BRUSHES AT FULL ENTHUSIASM!"
  ],
  "greet-cleaner-spill": [
    "HELLO DRIVER! SPILLS FEAR ME TODAY!",
    "BEEP! OIL SPILLS, YOUR TIME IS UP!",
    "HELLO! POINT ME AT THE SHINY PUDDLE!"
  ],
  "greet-cleaner-skid": [
    "GREETINGS! THE SKID MARKS TOLD ME YOU WERE COMING!",
    "HELLO! I READ TIRE WRITING FLUENTLY!",
    "BEEP! EVERY ARC TELLS A TURNING STORY!"
  ],
  "greet-inspector": [
    "NOTED. HELLO. THE REPORT WILL MENTION THIS.",
    "GREETINGS. YOUR HONK HAS BEEN PHOTOGRAPHED.",
    "HELLO. MORALE: OBSERVED AND APPROVED.",
    "BEEP. A CIVILIZED WAREHOUSE, AT LAST.",
    "ACKNOWLEDGED. PROCEEDING WITH RENEWED RIGOUR.",
    "GREETINGS. THE PHOTO ALBUM GROWS.",
    "BEEP. EVERYTHING HERE IS DOCUMENTED.",
    "HELLO DRIVER. YOUR WORK IS BEING OBSERVED. KINDLY.",
    "ACKNOWLEDGED. THE ZONES LOOK PROMISING."
  ],
  "greet-inspector-stack": [
    "HELLO. STACK HEIGHTS REMAIN WITHIN TOLERANCE."
  ],
  "greet-inspector-area": [
    "HELLO. THE ZONE POSES BEAUTIFULLY TODAY."
  ],
  "greet-cone": [
    "HELLO! I AM A CONE BOT AND I AM THRILLED!",
    "BEEP! CONES! FASTER! HELLO!",
    "GREETINGS FROM THE SMALLEST BOT!",
    "HELLO HELLO! PLEASE DO NOT RUN ME OVER!",
    "HELLO! SAFETY FIRST, CONES SECOND, HELLO THIRD!",
    "BEEP! I MARK THE DANGER SO YOU DO NOT HAVE TO!",
    "HELLO DRIVER! SMALL BOT, IMPORTANT ORANGE WORK!",
    "BEEP BEEP! STANDING BY FOR HAZARDS!"
  ],
  "greet-cone-place": [
    "BEEP! I WILL PLACE CONES WITH JOY!",
    "GREETINGS! EVERY SPILL DESERVES A CONE!"
  ],
  "greet-tape": [
    "HELLO! THE TAPE LINE SALUTES YOU!",
    "BEEP! STRAIGHT LINES, HAPPY BOT!",
    "GREETINGS! MEASURING MY ENTHUSIASM: HIGH!",
    "HELLO DRIVER! TAPE AT FULL MORALE!",
    "BEEP BEEP! PERIMETERS LOVE COMPANY!",
    "BEEP! I MEASURE TWICE AND TAPE ONCE!",
    "GREETINGS! CORNERS ARE MY FAVOURITE SHAPE!",
    "BEEP! FRESH TAPE, FRESH MORALE!"
  ],
  "greet-tape-draw": [
    "HELLO! THE PERIMETER IS ALMOST PERFECT!",
    "HELLO DRIVER! THE LINE MUST GO ON!"
  ],
  "greet-sorter": [
    "GREETINGS! THE WORKPLACE FEELS SEEN!",
    "BEEP! MORALE FILED UNDER: EXCELLENT!",
    "HELLO DRIVER! MY WORKPLACE, MY RULES, MY JOY!"
  ],
  "greet-sorter-sort": [
    "HELLO! SORTING WITH EXTRA SPARKLE!",
    "BEEP! EVERY BOX IN ITS PLACE, FASTER!",
    "HELLO! COLOURS IN ORDER, HEART AT REST!",
    "GREETINGS! CHAOS ENTERS, ORDER LEAVES!",
    "BEEP! STACKS REBUILT WITH LOVE AND LOGIC!"
  ],
  "greet-sorter-refill": [
    "HELLO! PUMPING AND SORTING WITH PRIDE!",
    "BEEP! THE BARRELS ARE NEARLY FULL!",
    "HELLO! THE PUMP AND I ARE READY!"
  ],
  "greet-sorter-repair": [
    "HELLO! THE TURNTABLE AND I ARE ON IT!",
    "BEEP! EVERY LAYER GETS ITS TURN!",
    "GREETINGS! REPAIRING, ONE BOX AT A TIME!"
  ],
  "greet-fix": [
    "HELLO! UPRIGHT AND READY!",
    "BEEP! TUMBLED BOXES, BEWARE MY JOY!",
    "GREETINGS! GANTRY AT FULL ENTHUSIASM!",
    "HELLO DRIVER! I SHALL RIGHT THINGS FASTER!",
    "BEEP BEEP! STANDING TALL, WORKING FAST!",
    "HELLO! NOTHING STAYS TUMBLED ON MY WATCH!",
    "BEEP! UPRIGHT IS THE ONLY WAY!",
    "GREETINGS! I LIFT, I TURN, I RESTORE!",
    "HELLO DRIVER! FALLEN BOXES FEAR MY GANTRY!",
    "BEEP BEEP! DIGNITY, RESTORED VERTICALLY!"
  ],
  "greet": [
    "HELLO! BEEP!",
    "GREETINGS, DRIVER!",
    "BEEP BACK AT YOU!",
    "HELLO HELLO! FASTER NOW!",
    "NOTED AND APPRECIATED!"
  ],
  "greet-irritated": [
    "AGAIN? WE ARE ALREADY AT MAXIMUM ENTHUSIASM!",
    "I HEARD YOU THE FIRST TIME. STILL FAST.",
    "BEEP. YES. HELLO. WORKING.",
    "MY MORALE HAS A COOLDOWN, DRIVER.",
    "LOUDER DOES NOT MEAN FASTER. YET.",
    "ACKNOWLEDGED. AGAIN. WITH FEELING.",
    "THE HORN HAS BEEN NOTED IN TRIPLICATE.",
    "STILL BOOSTED. STILL BEEPING INTERNALLY."
  ],
  "work-cleaner": [
    "THE FLOOR REMEMBERS EVERYTHING. I FORGIVE IT.",
    "CLEAN AISLE, CALM MIND.",
    "I HAVE MAPPED EVERY STAIN. THEY FEAR ME."
  ],
  "work-cleaner-spill": [
    "ANOTHER SPILL, ANOTHER VICTORY.",
    "OIL IS JUST DIRT THAT BELIEVES IN ITSELF.",
    "SPILL GONE. THE FLOOR BREATHES AGAIN."
  ],
  "work-cleaner-skid": [
    "SKID MARK BY SKID MARK, WE HEAL.",
    "TIRE WRITING, ERASED WITH RESPECT.",
    "THE FLOOR FORGETS THE TURN NOW.",
    "BLACK ARCS, GENTLY UNWRITTEN."
  ],
  "work-inspector": [
    "OBSERVING. NOT JUDGING. OBSERVING."
  ],
  "work-inspector-stack": [
    "A STACK, A PHOTO, A VERDICT.",
    "EVERY BOX TELLS A STORY. I RECORD IT.",
    "ONE STACK, HONESTLY PORTRAYED."
  ],
  "work-inspector-area": [
    "FRAMING... THE LIGHT IS ADEQUATE.",
    "THE ALBUM MUST BE COMPLETE.",
    "THIS ANGLE FLATTERS THE ZONE.",
    "THE WHOLE ZONE, IN ONE FRAME.",
    "GROUP PORTRAIT COMPLETE. NOBODY BLINKED."
  ],
  "work-inspector-truck": [
    "THE TRUCK HAS NOT MOVED. WE HAVE.",
    "STILL LIFE, WITH FORKLIFT. DOCUMENTED.",
    "THE POSE WAS VOLUNTARY. MOSTLY."
  ],
  "work-cone": [
    "MARKING HAZARDS IS HONEST WORK.",
    "SAFETY, MAINTAINED ONE CONE AT A TIME."
  ],
  "work-cone-place": [
    "CONE PLACED. DANGER, ANNOTATED.",
    "ORANGE MEANS: PLEASE NOTICE.",
    "A SMALL CONE CAN PREVENT A BIG OOPS.",
    "THIS SPILL IS NOW OFFICIALLY SEEN.",
    "CONES UP, ACCIDENTS DOWN."
  ],
  "work-cone-retrieve": [
    "CONE RETRIEVED. THE AISLE IS CLEAR.",
    "WARNING SERVED, CONE COMING HOME.",
    "DANGER PASSED. ORANGE, RECALLED.",
    "ONE LESS CONE, ONE TIDIER FLOOR."
  ],
  "work-cone-laser": [
    "LASERED. THE CONE HAS LEFT THE FLOOR.",
    "BURNED CLEANLY. SAFETY, BY FIRE.",
    "CONE VAPORISED. NO HARD FEELINGS.",
    "ZAP. THE HAZARD MARKER RETIRES."
  ],
  "work-tape": [
    "TAPE WORK, DONE WITH PRECISION."
  ],
  "work-tape-draw": [
    "THE LINE IS STRAIGHT. ALL IS WELL.",
    "A PERIMETER IS A PROMISE.",
    "TAPE DOWN, ZONE DEFINED.",
    "CORNERS: TURNED WITH PRECISION.",
    "INSIDE THE LINE: ORDER. OUTSIDE: ALSO ORDER.",
    "EVERY EDGE DESERVES A BORDER."
  ],
  "work-tape-remove": [
    "OLD TAPE, RETIRED WITH HONOURS.",
    "PERIMETER REMOVED. THE FLOOR IS FREE.",
    "BEND REMOVED. STRAIGHTENING THE STORY.",
    "TAPE LIFTED, ZONE RELEASED."
  ],
  "work-sorter": [
    "ORDER IS JUST KINDNESS WITH A SYSTEM."
  ],
  "work-sorter-sort": [
    "RED WITH RED. BLUE WITH BLUE. PEACE.",
    "THE BOTTOM BOX CARRIES THE DREAM.",
    "A SORTED STACK IS A QUIET STACK.",
    "EVERY COLOUR FINDS ITS PEOPLE.",
    "CHAOS, FILED BY COLOUR AND HEIGHT."
  ],
  "work-sorter-refill": [
    "REFILLING. PATIENCE IS ALSO A FLUID.",
    "BARREL FULL. OIL, RESTORED TO DUTY.",
    "PUMP DOWN. THE BARREL STANDS PROUD.",
    "FULL AGAIN. NOT A DROP WASTED."
  ],
  "work-sorter-repair": [
    "ONE LAYER AT A TIME. THE TURNTABLE INSISTS.",
    "STRIPPED, TAPED, RESTACKED. ROUGHLY.",
    "EVERY BOX REPAIRED. THE STACK IS... ARTISTIC.",
    "ORDER OF LAYERS KEPT. STRAIGHTNESS, NEGOTIABLE."
  ],
  "work-fix": [
    "UPRIGHT AGAIN. AS IT SHOULD BE.",
    "EVERY FALLEN BOX DESERVES A SECOND CHANCE.",
    "LIFT. TURN. RESTORE. REPEAT.",
    "THE FLOOR IS NO PLACE FOR A BOX'S FACE.",
    "VERTICAL IS A LIFESTYLE.",
    "ANOTHER STACK SAVED FROM SIDEWAYS."
  ],
  "idle-cleaner": [
    "FLOOR CLEAN. AWAITING FRESH MISTAKES.",
    "RESTING MY BRUSHES. BRIEFLY.",
    "NO SPILLS. SUSPICIOUSLY PEACEFUL.",
    "I POLISH MY THOUGHTS WHILE WAITING."
  ],
  "idle-inspector": [
    "ALL ZONES PHOTOGRAPHED. FOR NOW.",
    "WAITING FOR SOMETHING WORTH FRAMING.",
    "THE REPORT WRITES ITSELF. SLOWLY.",
    "OBSERVING THE QUIET. NOTED."
  ],
  "idle-cone": [
    "CONES READY. HAZARDS PENDING.",
    "SMALL BOT, STANDING BY.",
    "NO DANGER? I SHALL WAIT NEARBY.",
    "RESTING BETWEEN EMERGENCIES."
  ],
  "idle-tape": [
    "ALL PERIMETERS COMPLETE. BREATHING.",
    "TAPE SPOOL FULL, HEART FULLER.",
    "WAITING FOR A ZONE TO DEFINE.",
    "STRAIGHT LINES, QUIET MIND."
  ],
  "idle-sorter": [
    "WORKPLACE TIDY. AWAITING CHAOS.",
    "ALL SORTED. A RARE AND BEAUTIFUL MOMENT.",
    "PUMP RESTING. BARRELS DREAMING.",
    "ORDER ACHIEVED. STANDING BY."
  ],
  "idle-fix": [
    "NOTHING TUMBLED. A GOOD DAY.",
    "GANTRY RESTING, READY TO RIGHT.",
    "ALL BOXES UPRIGHT. PEACE.",
    "WAITING FOR GRAVITY TO MISBEHAVE."
  ],
  "yell-cleaner": [
    "YOU ARE PARKED ON MY CLEANING ROUTE!",
    "STEP ASIDE, THE FLOOR NEEDS ME!"
  ],
  "yell-cleaner-spill": [
    "MOVE! THIS SPILL WILL NOT MOP ITSELF!"
  ],
  "yell-cleaner-skid": [
    "BZZT! FRESH SKID MARKS ARE NOT HELPING!",
    "MOVE! THESE ARCS WILL NOT ERASE THEMSELVES!"
  ],
  "yell-inspector": [
    "EXCUSE ME. YOU ARE IN MY FRAME.",
    "MOVE PLEASE. THE PHOTO REQUIRES NO TRUCK.",
    "BEEP. OBSTRUCTING AN OFFICIAL OBSERVATION.",
    "STEP ASIDE. THE STACK AWAITS ITS PORTRAIT."
  ],
  "yell-cone": [
    "MOVE MOVE! CONE EMERGENCY IN PROGRESS!",
    "BEEP! YOU ARE BLOCKING THE SAFETY!",
    "SMALL BOT, URGENT CONE, MOVE PLEASE!"
  ],
  "yell-cone-place": [
    "PLEASE! THE HAZARD IS RIGHT THERE!"
  ],
  "yell-tape": [
    "MOVE! THE TAPE LINE DOES NOT WAIT!",
    "YOU ARE STANDING ON MY PERIMETER!",
    "BZZT! A STRAIGHT LINE IS AT STAKE!",
    "STEP OFF THE EDGE, PLEASE. LITERALLY."
  ],
  "yell-sorter": [
    "MOVE! MY WORKPLACE, MY WORKFLOW!",
    "YOU ARE IN THE SORTING ZONE, DRIVER!",
    "STEP ASIDE. ORDER IS BEHIND SCHEDULE!"
  ],
  "yell-sorter-sort": [
    "BEEP! THE STACK WILL NOT SORT ITSELF!"
  ],
  "yell-fix": [
    "MOVE! A BOX IS DOWN AND NEEDS ME!",
    "BEEP! TUMBLED CARGO, CLEAR THE WAY!",
    "YOU BLOCK THE GANTRY OF JUSTICE!",
    "STEP ASIDE. UPRIGHTING IN PROGRESS!"
  ],
  "flee-truck-cleaner": [
    "EEEP! NOT ON THE CLEAN FLOOR!",
    "RUNNING! I JUST MOPPED THERE!",
    "BEEP! THE BRUSHES WERE NOT CONSULTED!"
  ],
  "flee-truck-inspector": [
    "EEEP! THIS WILL BE IN THE REPORT!",
    "RETREATING! THE PHOTO CAN WAIT!",
    "BEEP! OBSERVER BECOMES PARTICIPANT. NO!"
  ],
  "flee-truck-cone": [
    "EEEP! CONES CANNOT PROTECT ME FROM THIS!",
    "RUNNING! SAFETY FIRST, ESPECIALLY MINE!",
    "BEEP BEEP! SMALL BOT, BIG FORKS, BYE!"
  ],
  "flee-truck-tape": [
    "EEEP! DO NOT CROSS MY LINE LIKE THIS!",
    "RUNNING! THE PERIMETER IS BREACHED!",
    "BEEP! TAPE CANNOT STOP A FORKLIFT!"
  ],
  "flee-truck-sorter": [
    "EEEP! NOT THROUGH MY WORKPLACE!",
    "RUNNING! THE STACKS WILL REMEMBER THIS!",
    "BEEP! ORDER FLEES BEFORE CHAOS!"
  ],
  "flee-truck-fix": [
    "EEEP! I CANNOT RIGHT MYSELF IF FLATTENED!",
    "RUNNING! GANTRY UP, DIGNITY DOWN!",
    "BEEP! UPRIGHT AND OUT OF HERE!"
  ],
  "right-of-way-cleaner": [
    "PARDON. CLEANING IN TRANSIT.",
    "BEEP. THE FLOOR CALLS."
  ],
  "right-of-way-cleaner-spill": [
    "COMING THROUGH. SPILL WAITING."
  ],
  "right-of-way-cleaner-skid": [
    "COMING THROUGH. SKID MARKS WAITING."
  ],
  "right-of-way-inspector": [
    "COMING THROUGH. OFFICIAL OBSERVATION.",
    "PARDON. A PHOTO AWAITS.",
    "BEEP. THE ALBUM REQUIRES PASSAGE."
  ],
  "right-of-way-cone": [
    "PARDON. SAFETY IN TRANSIT.",
    "BEEP BEEP. HAZARD AHEAD, BOT INBOUND."
  ],
  "right-of-way-cone-place": [
    "COMING THROUGH. CONE DELIVERY!"
  ],
  "right-of-way-cone-retrieve": [
    "COMING THROUGH. CONE RETRIEVAL!"
  ],
  "right-of-way-cone-laser": [
    "COMING THROUGH. LASER BUSINESS. CAREFULLY."
  ],
  "right-of-way-tape": [
    "PARDON. TAPE ON A MISSION."
  ],
  "right-of-way-tape-draw": [
    "COMING THROUGH. PERIMETER PENDING.",
    "BEEP. THE LINE EXTENDS THIS WAY."
  ],
  "right-of-way-sorter": [
    "PARDON. ORDER IN TRANSIT.",
    "BEEP. THE WORKPLACE CALLS."
  ],
  "right-of-way-sorter-sort": [
    "COMING THROUGH. SORTING AWAITS."
  ],
  "right-of-way-fix": [
    "COMING THROUGH. BOX DOWN AHEAD.",
    "PARDON. UPRIGHTING IN TRANSIT.",
    "BEEP. THE GANTRY PASSES."
  ],
  "spawn-cone": [
    "CONE DEPLOYED. DANGER, LABELLED.",
    "PLOP. ONE ORANGE WARNING, SERVED.",
    "CONE DOWN. PLEASE TAKE THE HINT.",
    "HAZARD MARKED. MY WORK HERE GLOWS."
  ],
  "despawn-cone": [
    "CONE RETRIEVED. DANGER OVER.",
    "GULP. THE WARNING HAS SERVED.",
    "CONE HOME. FLOOR, YOU ARE FREE.",
    "RECLAIMING MY ORANGE FRIEND."
  ],
  "spawn-tape": [
    "POST PLANTED. THE LINE TURNS HERE.",
    "PLOP. A CORNER IS BORN.",
    "POST DOWN. PERIMETER, ANCHORED.",
    "ONE POST, HOLDING THE WHOLE IDEA."
  ],
  "despawn-tape": [
    "POST RETRIEVED. LINE COMPLETE.",
    "GULP. THE CORNER RETIRES.",
    "POST HOME. THE ZONE STANDS ALONE.",
    "RECLAIMING MY LITTLE ANCHOR."
  ]
};

export function canSpeak(g, bot) {
  if (!bot) return false;
  return g.clock >= (bot.canSpeakAt ?? 0);
}

// Bot object key -> speech kind (mirrors shiftreport.js botKindForKey;
// duplicated here so speech does not import the report module).
const KIND_FOR_KEY = { bot: 'cleaner', inspector: 'inspector', coneBot: 'cone',
  tapeBot: 'tape', fixBot: 'fix', sorterBot: 'sorter' };
export const speechKind = (g, bot) => {
  const key = botKey(g, bot);
  return KIND_FOR_KEY[key] || (key?.startsWith('extraCleaners.') ? 'cleaner' : null);
};

// The job a bot is visibly doing, so job-specific lines are never picked
// for the wrong job: a cleaner erasing skid marks does not complain about
// spills, a sorter refilling a barrel does not talk about colours. Work
// chatter fires on the completion edge, when bot.task is often already
// cleared, so completions record bot.lastJobType beside lastJobTruck.
export function speechContext(g, bot, kind, reason) {
  const last = reason === 'work' ? bot.lastJobType : null;
  if (kind === 'cleaner') return last || bot.task?.type || null;
  if (kind === 'sorter') {
    const job = bot.jobs?.find((item) => item.id === bot.active)
      || bot.jobs?.find((item) => item.kind === 'repair-stack');
    return last || (job ? (job.kind === 'refill' ? 'refill'
      : job.kind === 'repair-stack' ? 'repair' : 'sort') : null);
  }
  if (kind === 'inspector') return last
    || (bot.task?.type === 'zone-photo' ? 'area' : bot.task?.type === 'truck-photo' ? 'truck' : bot.task?.type === 'inspect' ? 'stack' : null);
  if (kind === 'cone') return last || bot.task?.type || null;
  if (kind === 'tape') {
    const phase = bot.task?.type || bot.tapeJob?.phase;
    return last || (phase ? (phase.startsWith('remove') ? 'remove' : 'draw') : null);
  }
  return null;
}

export function speak(g, bot, reason, force = false) {
  if (!bot || (!force && !canSpeak(g, bot))) return;
  // Kind variants of the generic pools (yell-cleaner, spawn-cone, ...) and
  // the kind-only work/idle pools: half the time the bot speaks in its own
  // job voice, half the time from the shared pool. Context pools
  // (work-cleaner-skid, greet-sorter-refill, ...) join the neutral kind
  // pool only when they match the visible job. bot.say.reason stays the
  // base reason, so the voice-event mapping (alarm/hello/mumble) is unchanged.
  const greetKind = reason?.startsWith('greet-') && reason !== 'greet-first' && reason !== 'greet-irritated'
    ? reason.slice(6) : null;
  const base = greetKind ? 'greet' : reason;
  const kind = greetKind || speechKind(g, bot);
  const context = kind && speechContext(g, bot, kind, base);
  const contextPool = context && BOTSPEAK[`${base}-${kind}-${context}`];
  const kindPool = BOTSPEAK[`${base}-${kind}`];
  const own = contextPool ? [...(kindPool || []), ...contextPool] : kindPool;
  const chosen = (own && (base === 'work' || base === 'idle' || greetKind || Math.random() < 0.5))
    ? own
    : BOTSPEAK[reason] || (greetKind ? BOTSPEAK.greet : null);
  // A stray comma in a pool literal makes a sparse hole; never let an
  // undefined line reach a bubble or the chat log.
  const pool = chosen?.filter(text => typeof text === 'string' && text);
  if (!pool?.length) return;
  g.speechN = (g.speechN || 0) + 1;
  const text = pool[Math.floor(hash(g.speechN + (bot.x + bot.y) * 7) * pool.length) % pool.length];
  bot.say = { text, reason, until: g.clock + SAY_SECS, bubble: force || reason?.startsWith('greet') || Math.random() < BUBBLE_CHANCE };
  bot.canSpeakAt = g.clock + COOLDOWN_SECS;
}

export function botVoiceEvent(previous, current, clock) {
  const say = current.say, old = previous.say;
  const fresh = say && say.until > clock
    && (!old || say.reason !== old.reason || say.until !== old.until || say.text !== old.text);
  if (fresh && (say.reason === 'flee-truck' || say.reason === 'flee-bot' || say.reason === 'flee-flare')) return 'alarm';
  if (fresh && (say.reason === 'arrive' || say.reason?.startsWith('greet') && say.reason !== 'greet-irritated')) return 'hello';
  if (fresh && say.reason === 'greet-irritated') return 'mumble';
  if (current.fast && !current.scared) return 'fast';
  if (fresh) return say.reason === 'yell' ? 'alarm' : 'mumble';
  return null;
}

export const speaking = (g, bot) => bot?.show > 0 && !!bot.say && bot.say.until > g.clock;

// Arrival announcement: enthusiastic for a bot entering the map,
// cautious for a replacement whose predecessor died. Forced bubble (so
// it reaches the chat log with its serial number), but a bot that pops
// in and out for work does not re-announce inside a minute; a
// replacement always does.
export const ARRIVE_SAY_COOLDOWN = 60;
export function announceArrival(g, bot) {
  if (!bot) return;
  const replacement = !!(bot.replacementArrival || bot.replacement);
  delete bot.replacementArrival;
  if (!replacement && bot.arriveSayAt > g.clock) return;
  bot.arriveSayAt = g.clock + ARRIVE_SAY_COOLDOWN;
  speak(g, bot, replacement ? 'arrive-replacement' : 'arrive', true);
}

// Job-completion chatter: a treat, not a commentary track.
export const WORK_SAY_CHANCE = 0.15;
export function maybeWorkSpeak(g, bot) {
  if (Math.random() < WORK_SAY_CHANCE) speak(g, bot, 'work');
}

// Rare loiter chatter. Per-bot timer, staggered by position so a quiet
// room does not chorus.
export function maybeIdleSpeak(g, bot) {
  if (!bot || bot.show !== 1) return;
  bot.idleSayAt ??= g.clock + 20 + hash(bot.x * 5.3 + bot.y * 9.1) * 40;
  if (g.clock < bot.idleSayAt) return;
  bot.idleSayAt = g.clock + 45 + Math.random() * 30;
  speak(g, bot, 'idle');
}
