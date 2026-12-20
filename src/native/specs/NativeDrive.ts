import { TurboModuleRegistry, type TurboModule } from 'react-native';

export interface DriveSession {
    account: string;
    token: string;
}

export interface Spec extends TurboModule {
    session(interactive: boolean): Promise<DriveSession>;
    signOut(): Promise<void>;
}

export default TurboModuleRegistry.get<Spec>('NativeDrive');
