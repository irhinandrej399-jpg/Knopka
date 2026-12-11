#import <AppKit/AppKit.h>
#import <SafariServices/SafariServices.h>

@interface KnopkaAppDelegate : NSObject <NSApplicationDelegate>
@end

@implementation KnopkaAppDelegate

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    NSAlert *alert = [[NSAlert alloc] init];
    alert.messageText = @"Knopka для Safari";
    alert.informativeText = @"Включите Knopka в расширениях Safari. Параметры письма можно указать в меню Knopka на панели Safari.";
    [alert addButtonWithTitle:@"Открыть настройки Safari"];
    [alert addButtonWithTitle:@"Закрыть"];
    if ([alert runModal] != NSAlertFirstButtonReturn) {
        [NSApp terminate:nil];
        return;
    }

    NSString *identifier = [NSBundle.mainBundle.bundleIdentifier stringByAppendingString:@".Extension"];
    [SFSafariApplication showPreferencesForExtensionWithIdentifier:identifier completionHandler:^(NSError *error) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if (error) {
                NSAlert *failure = [[NSAlert alloc] init];
                failure.messageText = @"Не удалось открыть настройки Knopka";
                failure.informativeText = @"Откройте Safari → Настройки → Расширения. Safari показывает Knopka после регистрации приложения и проверки подписи.";
                [failure runModal];
            }
            [NSApp terminate:nil];
        });
    }];
}

@end

int main(void) {
    @autoreleasepool {
        NSApplication *app = NSApplication.sharedApplication;
        KnopkaAppDelegate *delegate = [[KnopkaAppDelegate alloc] init];
        app.delegate = delegate;
        [app run];
    }
    return 0;
}
