import { Alert, Box, Chip, CircularProgress, Container, Stack, Typography } from "@mui/material";
import { useQuery } from "@tanstack/react-query";
import { fetchHealth } from "./api";

function HealthStatus() {
  const { data, error, isPending } = useQuery({ queryKey: ["health"], queryFn: fetchHealth, retry: 1 });
  if (isPending) return <CircularProgress size={20} aria-label="Checking API" />;
  if (error) return <Alert severity="error">API unreachable: {error.message}</Alert>;
  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: "center", flexWrap: "wrap" }}>
      <Chip color="success" label={`API ${data.status}`} />
      <Chip variant="outlined" label={`version ${data.version}`} />
      <Chip
        color={data.hereConfigured ? "success" : "warning"}
        variant="outlined"
        label={data.hereConfigured ? "HERE key configured" : "HERE key missing"}
      />
    </Stack>
  );
}

export default function App() {
  return (
    <Container maxWidth="sm">
      <Box sx={{ py: 6 }}>
        <Typography variant="h4" component="h1" gutterBottom>
          Weather-Aware Truck Routing
        </Typography>
        <Typography color="text.secondary" sx={{ mb: 3 }}>
          Skeleton build. Route analysis arrives in a later milestone.
        </Typography>
        <HealthStatus />
      </Box>
    </Container>
  );
}
