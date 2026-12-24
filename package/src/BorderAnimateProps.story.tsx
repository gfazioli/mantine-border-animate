import { Box, Button, Flex, Group, Stack, Text } from '@mantine/core';
import React from 'react';
import { BorderAnimate, BorderAnimateProps } from './BorderAnimate';

export default {
  title: 'BorderAnimate Props',
  args: {
    variant: 'beam',
    duration: 5,
    borderWidth: 1,
    radius: 12,
    size: 10,
    blur: 0,
    colorFrom: '#ffaa40',
    colorTo: '#9c40ff',
    reverse: false,
    delay: 0,
    withMask: true,
    borderOpacity: 1,
    zIndex: 1,
    show: true,
    animate: true,
    angle: 0,
  },
  argTypes: {
    variant: {
      control: 'select',
      options: ['beam', 'glow', 'pulse'],
    },
    duration: { control: { type: 'number', min: 0.5, max: 20, step: 0.5 } },
    borderWidth: { control: { type: 'number', min: 1, max: 10, step: 1 } },
    radius: { control: { type: 'number', min: 0, max: 50, step: 1 } },
    size: { control: { type: 'number', min: 1, max: 50, step: 1 } },
    blur: { control: { type: 'number', min: 0, max: 20, step: 1 } },
    colorFrom: { control: 'color' },
    colorTo: { control: 'color' },
    reverse: { control: 'boolean' },
    delay: { control: { type: 'number', min: 0, max: 10, step: 0.5 } },
    withMask: { control: 'boolean' },
    borderOpacity: { control: { type: 'number', min: 0, max: 1, step: 0.1 } },
    zIndex: { control: { type: 'number', min: -10, max: 100, step: 1 } },
    show: { control: 'boolean' },
    animate: { control: 'boolean' },
    angle: { control: { type: 'number', min: 0, max: 360, step: 1 } },
  },
};

export function Usage(props: BorderAnimateProps) {
  return (
    <BorderAnimate {...props} w={300} h={200} p={1}>
      <Box
        w="100%"
        h="100%"
        style={{
          backgroundColor: 'var(--mantine-color-default)',
          borderRadius: Math.max(0, Number(props.radius ?? 12) - Number(props.borderWidth ?? 2)),
        }}
      />
    </BorderAnimate>
  );
}

export function WithButton(props: BorderAnimateProps) {
  return (
    <Flex direction="column" align="center" gap="md">
      <BorderAnimate {...props} display="inline-flex" p={0} radius={4} size="sm">
        <Button>Click me</Button>
      </BorderAnimate>
      <BorderAnimate {...props} display="inline-flex" p={0} radius={256} size="sm">
        <Button radius={256} variant="default">
          Click me
        </Button>
      </BorderAnimate>
    </Flex>
  );
}

export function Multiple(props: BorderAnimateProps) {
  return (
    <BorderAnimate w={400} h={250}>
      <BorderAnimate
        w={400}
        h={250}
        duration={55}
        reverse
        borderWidth={1}
        size="lg"
        colorFrom="#ff6b6b"
        colorTo="#2b00ffff"
      >
        <BorderAnimate
          w={400}
          h={250}
          duration={23}
          withMask={false}
          size="xl"
          borderOpacity={0.2}
          blur={14}
          zIndex={-1}
        >
          <BorderAnimate w={400} h={250} variant="glow" blur={4}>
            <Box
              w="100%"
              h="100%"
              p="md"
              style={{
                backgroundColor: 'var(--mantine-color-default)',
                borderRadius: Math.max(
                  0,
                  Number(props.radius ?? 12) - Number(props.borderWidth ?? 2)
                ),
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              Animated Border Effect
            </Box>
          </BorderAnimate>
        </BorderAnimate>
      </BorderAnimate>
    </BorderAnimate>
  );
}

export function WithContent(props: BorderAnimateProps) {
  return (
    <BorderAnimate {...props} w={400} h={250} p={1}>
      <Box
        w="100%"
        h="100%"
        p="md"
        style={{
          backgroundColor: 'var(--mantine-color-default)',
          borderRadius: Math.max(0, Number(props.radius ?? 12) - Number(props.borderWidth ?? 2)),
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        Animated Border Effect
      </Box>
    </BorderAnimate>
  );
}

export function AllVariants() {
  const variants = ['beam', 'glow', 'pulse'] as const;

  return (
    <Group>
      {variants.map((variant) => (
        <Stack key={variant} align="center" gap="xs">
          <BorderAnimate
            variant={variant}
            w={200}
            h={150}
            p={10}
            colorFrom="#00ff88"
            colorTo="#00d4ff"
            duration={variant === 'beam' ? 5 : 2}
            blur={variant === 'glow' ? 4 : 0}
          >
            <Box
              w="100%"
              h="100%"
              style={{
                backgroundColor: 'var(--mantine-color-default)',
                borderRadius: 10,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Text c="white" size="sm" tt="capitalize">
                {variant}
              </Text>
            </Box>
          </BorderAnimate>
        </Stack>
      ))}
    </Group>
  );
}

export function BeamColorStops() {
  return (
    <Group>
      <Stack align="center" gap="xs">
        <BorderAnimate
          variant="beam"
          w={400}
          h={100}
          p={1}
          size="md"
          duration={4}
          colorStops={[
            { color: 'transparent', position: 0 },
            { color: 'green', position: 15 },
            { color: 'cyan', position: 35 },
            { color: 'yellow', position: 60 },
            { color: 'red', position: 85 },
            { color: 'transparent', position: 100 },
          ]}
        >
          <Box
            w="100%"
            h="100%"
            style={{ backgroundColor: 'var(--mantine-color-default)', borderRadius: 10 }}
          />
        </BorderAnimate>
        <Text size="xs" c="dimmed">
          Comet effect (wide rectangle)
        </Text>
      </Stack>
      <Stack align="center" gap="xs">
        <BorderAnimate
          variant="beam"
          w={200}
          h={200}
          p={1}
          size="md"
          duration={3}
          colorStops={[
            { color: 'transparent', position: 0 },
            { color: 'violet.3', position: 20 },
            { color: 'pink.5', position: 50 },
            { color: 'orange.5', position: 80 },
            { color: 'transparent', position: 100 },
          ]}
        >
          <Box
            w="100%"
            h="100%"
            style={{ backgroundColor: 'var(--mantine-color-default)', borderRadius: 10 }}
          />
        </BorderAnimate>
        <Text size="xs" c="dimmed">
          Sunset (square)
        </Text>
      </Stack>
    </Group>
  );
}

export function PulseVariant(props: BorderAnimateProps) {
  return (
    <Group>
      <BorderAnimate {...props} variant="pulse" p={1} w={200} h={150} duration={2}>
        <Box
          w="100%"
          h="100%"
          style={{ backgroundColor: 'var(--mantine-color-default)', borderRadius: 10 }}
        />
      </BorderAnimate>
    </Group>
  );
}

/** At every scale the keyword on the left and the number on the right draw the same ring (#31) */
export function ScaledTheme() {
  return (
    <Stack gap="xl" p="xl">
      {[1, 1.5, 2].map((scale) => (
        <Group
          key={scale}
          gap="xl"
          style={{ '--mantine-scale': scale } as React.CSSProperties}
          data-scale={scale}
        >
          <Text w={60}>× {scale}</Text>
          {(['md', 4] as const).map((borderWidth) => (
            <BorderAnimate
              key={borderWidth}
              variant="dash"
              animate={false}
              borderWidth={borderWidth}
              radius={12}
            >
              <Box w={160} h={80} />
            </BorderAnimate>
          ))}
        </Group>
      ))}
    </Stack>
  );
}
