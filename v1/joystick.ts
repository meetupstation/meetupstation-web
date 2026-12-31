import * as page from './page.js';

interface JoystickState {
    active: boolean;
    lastCommand: string;
    pointerId: number;
}

const joystickStates = new WeakMap<HTMLElement, JoystickState>();

document.addEventListener('pointerdown', function(event) {
    const target = event.target as HTMLElement;
    const joystick = target.closest('.joystick') as HTMLElement | null;

    if (!joystick) return;

    const stick = joystick.querySelector('.joystickStick') as HTMLElement;
    if (!stick) return;

    const roomId = Number.parseInt(
        getComputedStyle(joystick).getPropertyValue('--vroomid').trim()
    );

    // const rect = joystick.getBoundingClientRect();
    // const cx = rect.width / 2;
    // const cy = rect.height / 2;

    joystick.setPointerCapture(event.pointerId);

    const state = {
        active: true,
        lastCommand: '',
        pointerId: event.pointerId
    };

    joystickStates.set(joystick, state);

    moveJoystick(event, joystick, stick, roomId, state);
});

document.addEventListener('pointermove', function(event) {
    const target = event.target as HTMLElement;
    const joystick = target.closest('.joystick') as HTMLElement | null;

    if (!joystick) return;

    const state = joystickStates.get(joystick);
    if (!state || !state.active || state.pointerId !== event.pointerId) return;

    const stick = joystick.querySelector('.joystickStick') as HTMLElement;
    const roomId = Number.parseInt(
        getComputedStyle(joystick).getPropertyValue('--vroomid').trim()
    );

    moveJoystick(event, joystick, stick, roomId, state);
});

function moveJoystick(
    event: PointerEvent,
    joystick: HTMLElement,
    stick: HTMLElement,
    roomId: number,
    state: JoystickState
) {
    const rect = joystick.getBoundingClientRect();

    const cx = rect.width / 2;
    const cy = rect.height / 2;

    let dx = event.clientX - rect.left - cx;
    let dy = event.clientY - rect.top - cy;

    const max = Math.min(cx, cy) - 29;
    const distance = Math.hypot(dx, dy);

    if (distance > max) {
        dx = dx / distance * max;
        dy = dy / distance * max;
    }

    stick.style.left = `${cx - 29 + dx}px`;
    stick.style.top = `${cy - 29 + dy}px`;

    const horizontal = Math.abs(dx) > 15;
    const vertical = Math.abs(dy) > 15;

    let command = 'stop';

    if (vertical && dy < 0) {
        command = horizontal
            ? (dx < 0 ? 'forward,left' : 'forward,right')
            : 'forward';
    } else if (vertical && dy > 0) {
        command = horizontal
            ? (dx < 0 ? 'backward,left' : 'backward,right')
            : 'backward';
    } else if (horizontal) {
        command = dx < 0 ? 'left' : 'right';
    }

    sendJoystickCommand(roomId, command, state);
}

function sendJoystickCommand(roomId: number, command: string, state: JoystickState) {
    if (command === state.lastCommand) return;

    state.lastCommand = command;
    page.roomSendDataRaw(roomId, command);
}

function releaseJoystick(joystick: HTMLElement) {
    const state = joystickStates.get(joystick);
    if (!state || !state.active) return;

    state.active = false;

    const stick = joystick.querySelector('.joystickStick') as HTMLElement;

    stick.style.left = '51px';
    stick.style.top = '51px';

    const roomId = Number.parseInt(
        getComputedStyle(joystick).getPropertyValue('--vroomid').trim()
    );

    sendJoystickCommand(roomId, 'stop', state);

    joystickStates.delete(joystick);
}

document.addEventListener('pointerup', function(event) {
    const joysticks = document.querySelectorAll<HTMLElement>('.joystick');

    joysticks.forEach(joystick => {
        const state = joystickStates.get(joystick);

        if (state?.pointerId === event.pointerId) {
            releaseJoystick(joystick as HTMLElement);
        }
    });
});

document.addEventListener('pointercancel', function(event) {
    document.querySelectorAll<HTMLElement>('.joystick').forEach(joystick => {
        const state = joystickStates.get(joystick);

        if (state?.pointerId === event.pointerId) {
            releaseJoystick(joystick as HTMLElement);
        }
    });
});

// Stop all active joysticks if the browser loses focus.
window.addEventListener('blur', function() {
    document.querySelectorAll('.joystick').forEach(joystick => {
        releaseJoystick(joystick as HTMLElement);
    });
});
