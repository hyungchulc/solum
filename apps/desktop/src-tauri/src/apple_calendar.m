// Calendar and Reminders of this Mac for solumd (#143, #144): one question as JSON, one answer as JSON, in a program that ends afterwards.
// It asks for no permission. It decides nothing about what it reads: numbers and moments go out as EventKit has them, and
// packages/core/src/calendar/macRows.ts says what they mean. It changes something only for "save" and "delete", in one item, and only
// when that item is as solumd has read it.
#import <Foundation/Foundation.h>
#import <EventKit/EventKit.h>
#include <math.h>
#include <string.h>

// The same numbers are in packages/core/src/calendar/macServer.ts.
enum { Refused = 1, NotAsked = 2, WriteOnly = 3, Gone = 4, Changed = 5, NotTaken = 6, Damaged = 7 };

static id orNull(id value) { return value ?: [NSNull null]; }
static id moment(NSDate *date) { return date ? @(round(date.timeIntervalSince1970 * 1000)) : [NSNull null]; }
static NSDictionary *no(int code) { return @{@"code": @(code)}; }

// What JSON gave, only in the kind that is wanted.
static NSString *text(id value) { return [value isKindOfClass:NSString.class] ? value : nil; }
static NSNumber *number(id value) { return [value isKindOfClass:NSNumber.class] ? value : nil; }
static NSArray *list(id value) { return [value isKindOfClass:NSArray.class] ? value : nil; }
static NSDictionary *object(id value) { return [value isKindOfClass:NSDictionary.class] ? value : nil; }
static NSDate *dateOf(id value) { NSNumber *at = number(value); return at ? [NSDate dateWithTimeIntervalSince1970:at.doubleValue / 1000] : nil; }

// 0 when it may be read. 3 is full access since macOS 14, and was the only yes before. 4 is a yes to adding events alone.
static int refusal(EKEntityType kind) {
    switch ((NSInteger)[EKEventStore authorizationStatusForEntityType:kind]) {
        case 3: return 0;
        case 0: return NotAsked;
        case 4: return WriteOnly;
        default: return Refused;
    }
}

// One that rings at a place, or sends a mail, is not among those that Solum knows, and stays as it is.
static BOOL ringsAtTime(EKAlarm *alarm) {
    return alarm.proximity == EKAlarmProximityNone && alarm.structuredLocation == nil && alarm.type != EKAlarmTypeEmail;
}
static NSArray *alarmsOf(EKCalendarItem *item) {
    NSMutableArray *all = [NSMutableArray array];
    for (EKAlarm *alarm in item.alarms)
        if (ringsAtTime(alarm)) [all addObject:alarm.absoluteDate ? @{@"at": moment(alarm.absoluteDate)} : @{@"offset": @(alarm.relativeOffset)}];
    return all;
}
static NSDictionary *personOf(EKParticipant *person) {
    return @{@"name": orNull(person.name), @"url": orNull(person.URL.absoluteString), @"status": @(person.participantStatus), @"me": @(person.isCurrentUser)};
}

static NSMutableDictionary *itemOf(EKCalendarItem *item) {
    return [@{
        @"id": item.calendarItemIdentifier ?: @"", @"external": orNull(item.calendarItemExternalIdentifier), @"title": orNull(item.title), @"notes": orNull(item.notes),
        @"location": orNull(item.location), @"url": orNull(item.URL.absoluteString), @"modified": moment(item.lastModifiedDate), @"alarms": alarmsOf(item),
    } mutableCopy];
}
static NSDictionary *eventOf(EKEvent *event) {
    NSMutableDictionary *one = itemOf(event);
    NSMutableArray *guests = [NSMutableArray array];
    for (EKParticipant *guest in event.attendees) [guests addObject:personOf(guest)];
    [one addEntriesFromDictionary:@{
        @"start": moment(event.startDate), @"end": moment(event.endDate), @"allDay": @(event.isAllDay), @"zone": orNull(event.timeZone.name), @"occurrence": moment(event.occurrenceDate),
        @"repeats": @(event.hasRecurrenceRules), @"detached": @(event.isDetached), @"status": @(event.status), @"guests": guests,
        @"organizer": event.organizer ? personOf(event.organizer) : [NSNull null], @"birthday": @(event.calendar.type == EKCalendarTypeBirthday),
    }];
    return one;
}

static id part(NSInteger value) { return value == NSDateComponentUndefined ? [NSNull null] : @(value); }
static id componentsOf(NSDateComponents *date) {
    if (!date || date.year == NSDateComponentUndefined || date.month == NSDateComponentUndefined || date.day == NSDateComponentUndefined) return [NSNull null];
    return @{@"y": @(date.year), @"m": @(date.month), @"d": @(date.day), @"h": part(date.hour), @"mi": part(date.minute), @"s": part(date.second), @"zone": orNull(date.timeZone.name)};
}
static NSDictionary *ruleOf(EKRecurrenceRule *rule) {
    NSMutableArray *days = [NSMutableArray array];
    for (EKRecurrenceDayOfWeek *day in rule.daysOfTheWeek) [days addObject:@{@"day": @(day.dayOfTheWeek), @"week": @(day.weekNumber)}];
    return @{
        @"frequency": @(rule.frequency), @"interval": @(rule.interval), @"weekStart": @(rule.firstDayOfTheWeek), @"days": days, @"monthDays": rule.daysOfTheMonth ?: @[], @"yearDays": rule.daysOfTheYear ?: @[],
        @"weeks": rule.weeksOfTheYear ?: @[], @"months": rule.monthsOfTheYear ?: @[], @"positions": rule.setPositions ?: @[],
        @"count": @(rule.recurrenceEnd.occurrenceCount), @"until": moment(rule.recurrenceEnd.endDate),
    };
}
static NSDictionary *taskOf(EKReminder *task) {
    NSMutableDictionary *one = itemOf(task);
    NSMutableArray *rules = [NSMutableArray array];
    for (EKRecurrenceRule *rule in task.recurrenceRules) [rules addObject:ruleOf(rule)];
    [one addEntriesFromDictionary:@{
        @"due": componentsOf(task.dueDateComponents), @"begins": componentsOf(task.startDateComponents), @"completed": @(task.isCompleted), @"done": moment(task.completionDate),
        @"priority": @(task.priority), @"rules": rules,
    }];
    return one;
}

static NSDictionary *calendars(EKEventStore *store) {
    NSMutableArray *all = [NSMutableArray array];
    int events = refusal(EKEntityTypeEvent), tasks = refusal(EKEntityTypeReminder);
    // One of the two is enough. The other one is only not in the list then.
    if (events && tasks) return no(events == NotAsked && tasks != NotAsked ? tasks : events);
    for (int turn = 0; turn < 2; turn++) {
        if (turn ? tasks : events) continue;
        for (EKCalendar *calendar in [store calendarsForEntityType:turn ? EKEntityTypeReminder : EKEntityTypeEvent])
            [all addObject:@{
                @"id": calendar.calendarIdentifier ?: @"", @"name": orNull(calendar.title), @"source": calendar.source.title ?: @"", @"sourceType": @(calendar.source.sourceType), @"type": @(calendar.type),
                @"subscribed": @(calendar.isSubscribed), @"writable": @(calendar.allowsContentModifications), @"tasks": @(turn == 1),
            }];
    }
    return @{@"answer": @{@"calendars": all}};
}

static NSDictionary *events(EKEventStore *store, EKCalendar *calendar, NSDictionary *wanted) {
    NSDate *from = dateOf(wanted[@"from"]), *to = dateOf(wanted[@"to"]), *far = dateOf(wanted[@"far"]);
    if (!from || !to || !far) return no(Damaged);
    NSMutableArray *all = [NSMutableArray array];
    for (EKEvent *event in [store eventsMatchingPredicate:[store predicateForEventsWithStartDate:from endDate:to calendars:@[calendar]]]) [all addObject:eventOf(event)];
    for (EKEvent *event in [store eventsMatchingPredicate:[store predicateForEventsWithStartDate:to endDate:far calendars:@[calendar]]])
        // One that goes on over the end of the first stretch is in there already.
        if (!event.hasRecurrenceRules && !event.isDetached && [event.startDate compare:to] != NSOrderedAscending) [all addObject:eventOf(event)];
    return @{@"answer": @{@"events": all, @"zone": NSTimeZone.systemTimeZone.name}};
}

static NSDictionary *tasks(EKEventStore *store, EKCalendar *calendar) {
    dispatch_semaphore_t over = dispatch_semaphore_create(0);
    __block NSArray *found = nil;
    [store fetchRemindersMatchingPredicate:[store predicateForRemindersInCalendars:@[calendar]] completion:^(NSArray<EKReminder *> *reminders) {
        NSMutableArray *all = reminders ? [NSMutableArray array] : nil;
        for (EKReminder *task in reminders) [all addObject:taskOf(task)];
        found = all;
        dispatch_semaphore_signal(over);
    }];
    // solumd ends this program when it takes too long.
    dispatch_semaphore_wait(over, DISPATCH_TIME_FOREVER);
    return found ? @{@"answer": @{@"tasks": found}} : no(Damaged);
}

// The item with this UID in this calendar. The UID of the server is the name, and one that has none goes by its own id here.
static EKCalendarItem *find(EKEventStore *store, EKCalendar *calendar, NSString *uid) {
    if (!uid.length) return nil;
    EKCalendarItem *found = nil;
    for (EKCalendarItem *item in [store calendarItemsWithExternalIdentifier:uid]) {
        if (![item.calendar.calendarIdentifier isEqualToString:calendar.calendarIdentifier]) continue;
        // Of a row, the row itself and not one date that was moved.
        if (!found || ([found isKindOfClass:EKEvent.class] && ((EKEvent *)found).isDetached)) found = item;
    }
    if (found) return found;
    EKCalendarItem *own = [store calendarItemWithIdentifier:uid];
    return [own.calendar.calendarIdentifier isEqualToString:calendar.calendarIdentifier] ? own : nil;
}
static id anyOf(EKCalendarItem *item) {
    if ([item isKindOfClass:EKEvent.class]) return eventOf((EKEvent *)item);
    if ([item isKindOfClass:EKReminder.class]) return taskOf((EKReminder *)item);
    return [NSNull null];
}

static void setAlarms(EKCalendarItem *item, NSArray *wanted) {
    for (EKAlarm *alarm in [item.alarms copy]) if (ringsAtTime(alarm)) [item removeAlarm:alarm];
    for (id one in wanted) {
        NSDate *at = dateOf(object(one)[@"at"]);
        NSNumber *offset = number(object(one)[@"offset"]);
        if (at) [item addAlarm:[EKAlarm alarmWithAbsoluteDate:at]]; else if (offset) [item addAlarm:[EKAlarm alarmWithRelativeOffset:offset.doubleValue]];
    }
}
static NSDateComponents *componentsFrom(NSDictionary *date) {
    NSNumber *year = number(date[@"y"]), *month = number(date[@"m"]), *day = number(date[@"d"]), *hour = number(date[@"h"]);
    if (!year || !month || !day) return nil;
    NSDateComponents *made = [NSDateComponents new];
    made.calendar = [NSCalendar calendarWithIdentifier:NSCalendarIdentifierGregorian];
    made.year = year.integerValue; made.month = month.integerValue; made.day = day.integerValue;
    if (hour) {
        made.hour = hour.integerValue; made.minute = number(date[@"mi"]).integerValue; made.second = number(date[@"s"]).integerValue;
        NSString *zone = text(date[@"zone"]);
        if (zone) made.timeZone = [NSTimeZone timeZoneWithName:zone];
    }
    return made;
}

// What may be changed, and only as solumd has read it. 0 when it may.
static int blocked(EKCalendar *calendar, EKCalendarItem *item, NSDictionary *wanted) {
    if (!item) return Gone;
    if (!calendar.allowsContentModifications || item.hasRecurrenceRules) return NotTaken;
    if ([item isKindOfClass:EKEvent.class] && (((EKEvent *)item).isDetached || item.hasAttendees || ((EKEvent *)item).organizer)) return NotTaken;
    return [moment(item.lastModifiedDate) isEqual:orNull(number(wanted[@"modified"]))] ? 0 : Changed;
}

static NSDictionary *save(EKEventStore *store, EKCalendar *calendar, NSDictionary *wanted) {
    EKCalendarItem *item = find(store, calendar, text(wanted[@"uid"]));
    NSDictionary *change = object(wanted[@"change"]);
    int why = change ? blocked(calendar, item, wanted) : Damaged;
    if (why) return no(why);
    if (text(change[@"title"])) item.title = change[@"title"];
    if (text(change[@"notes"])) item.notes = [change[@"notes"] length] ? change[@"notes"] : nil;
    if (text(change[@"location"])) item.location = [change[@"location"] length] ? change[@"location"] : nil;
    NSError *error = nil;
    BOOL done = NO;
    if ([item isKindOfClass:EKEvent.class]) {
        EKEvent *event = (EKEvent *)item;
        NSDictionary *when = object(change[@"when"]);
        if (when) {
            NSDate *start = dateOf(when[@"start"]), *end = dateOf(when[@"end"]);
            NSString *zone = text(when[@"zone"]);
            NSTimeZone *place = zone ? [NSTimeZone timeZoneWithName:zone] : nil;
            if (!start || !end || (zone && !place)) return no(Damaged);
            event.allDay = number(when[@"allDay"]).boolValue;
            event.timeZone = place;
            event.startDate = start;
            event.endDate = end;
        }
        if (list(change[@"alarms"])) setAlarms(event, change[@"alarms"]);
        done = [store saveEvent:event span:EKSpanThisEvent commit:YES error:&error];
    } else if ([item isKindOfClass:EKReminder.class]) {
        EKReminder *task = (EKReminder *)item;
        if (change[@"begins"]) task.startDateComponents = componentsFrom(object(change[@"begins"]));
        if (change[@"due"]) task.dueDateComponents = componentsFrom(object(change[@"due"]));
        if (number(change[@"priority"])) task.priority = number(change[@"priority"]).unsignedIntegerValue;
        if (list(change[@"alarms"])) setAlarms(task, change[@"alarms"]);
        if (number(change[@"completed"])) task.completed = number(change[@"completed"]).boolValue;
        done = [store saveReminder:task commit:YES error:&error];
    }
    return done ? @{@"answer": @{@"item": anyOf(item)}} : no(NotTaken);
}

static NSDictionary *removeItem(EKEventStore *store, EKCalendar *calendar, NSDictionary *wanted) {
    EKCalendarItem *item = find(store, calendar, text(wanted[@"uid"]));
    int why = blocked(calendar, item, wanted);
    if (why) return no(why);
    NSError *error = nil;
    BOOL done = [item isKindOfClass:EKEvent.class] ? [store removeEvent:(EKEvent *)item span:EKSpanThisEvent commit:YES error:&error]
        : [item isKindOfClass:EKReminder.class] ? [store removeReminder:(EKReminder *)item commit:YES error:&error] : NO;
    return done ? @{@"answer": @{}} : no(NotTaken);
}

static NSDictionary *answer(NSDictionary *wanted) {
    NSString *what = text(wanted[@"what"]), *place = text(wanted[@"calendar"]);
    EKEventStore *store = [EKEventStore new];
    if ([what isEqualToString:@"calendars"]) return calendars(store);
    if (!what || !place) return no(Damaged);
    int seen = refusal(EKEntityTypeEvent), held = refusal(EKEntityTypeReminder);
    if (seen && held) return no(seen);
    EKCalendar *calendar = [store calendarWithIdentifier:place];
    if (!calendar) return no(seen ? seen : held ? held : Gone);
    int why = calendar.allowedEntityTypes & EKEntityMaskEvent ? seen : held;
    if (why) return no(why);
    if ([what isEqualToString:@"events"]) return events(store, calendar, wanted);
    if ([what isEqualToString:@"tasks"]) return tasks(store, calendar);
    if ([what isEqualToString:@"save"]) return save(store, calendar, wanted);
    if ([what isEqualToString:@"delete"]) return removeItem(store, calendar, wanted);
    NSArray *uids = list(wanted[@"uids"]);
    if (!uids) return no(Damaged);
    BOOL whole = [what isEqualToString:@"items"];
    if (!whole && ![what isEqualToString:@"there"]) return no(Damaged);
    NSMutableArray *all = [NSMutableArray array];
    for (NSString *uid in uids) {
        EKCalendarItem *item = find(store, calendar, text(uid));
        if (whole) [all addObject:item ? anyOf(item) : [NSNull null]]; else if (item) [all addObject:uid];
    }
    return @{@"answer": whole ? @{@"items": all, @"zone": NSTimeZone.systemTimeZone.name} : @{@"there": all}};
}

// The caller frees it. NULL only without memory.
char *solum_apple_calendar_answer(const char *question) {
    @autoreleasepool {
        NSDictionary *said = nil;
        @try {
            NSData *data = [NSData dataWithBytes:question length:strlen(question)];
            NSDictionary *wanted = object([NSJSONSerialization JSONObjectWithData:data options:0 error:NULL]);
            said = wanted ? answer(wanted) : no(Damaged);
            // One text of an event that is no valid Unicode must not cost all of them.
            if (![NSJSONSerialization isValidJSONObject:said]) said = no(Damaged);
            NSData *json = [NSJSONSerialization dataWithJSONObject:said options:0 error:NULL];
            NSString *line = json ? [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding] : nil;
            return strdup(line.UTF8String ?: "{\"code\":7}");
        } @catch (NSException *exception) {
            (void)exception;
            return strdup("{\"code\":7}");
        }
    }
}
